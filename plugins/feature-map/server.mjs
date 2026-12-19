// @ts-check
/** @import { PluginServerApi, Project, TaskDetail, BriefNoteContext, GateCheckOutcome } from "@fctry/plugin-sdk" */
import { join } from "node:path";
import { hasMaps, scan, touchesMaps } from "./catalog.mjs";

/** @param {BriefNoteContext} context */
function instruction({ task, role }) {
  if (role === "reviewer" || task.stage === "reviewing") {
    return "Compare actual user-visible behavior with the affected maps, drivers and uncovered changes. Report mismatches in your review; never edit or record as reviewer.";
  }
  if (task.process_id === "core/refine" && task.stage === "grilling") {
    return "Pass planned repository paths as paths to identify affected features. Include their user journeys, map, driver and record paths in the spec and flag coverage gaps. Do not edit the checkout.";
  }
  if (task.stage === "building" || task.stage === "fixing") {
    return "Update affected maps and drivers for changed behavior. Before final proofs run the local command from feature-map_get for each affected feature, include the records and re-check coverage.";
  }
  return null;
}

/** @param {PluginServerApi} fctry */
export default function register(fctry) {
  const { z } = fctry;
  const scope = {
    project: z
      .string()
      .min(1)
      .optional()
      .describe("Project id for the main checkout; omit when passing task"),
    task: z
      .string()
      .min(1)
      .optional()
      .describe("Task id for its worktree and changes; omit when passing project"),
    paths: z
      .array(z.string().min(1))
      .optional()
      .describe("Additional repository-relative paths to assess, including planned files"),
  };
  /** @param {string} project */
  const mode = (project) => fctry.settings.get(project).mode;
  /** @param {{project?: string | undefined, task?: string | undefined, paths?: string[] | undefined}} input */
  async function checkout({ project, task, paths = [] }) {
    if ((project === undefined) === (task === undefined))
      throw fctry.error("invalid_input", "Pass either project or task, not both.");
    if (task === undefined) {
      const info = /** @type {Project} */ (await fctry.call("project.get", { id: project }));
      return { id: info.id, cwd: info.repoPath, paths };
    }
    const detail = /** @type {TaskDetail} */ (await fctry.call("task.get", { id: task }));
    if (detail.worktree_path === null)
      return { id: detail.project_id, cwd: detail.project.repoPath, paths };
    const diff = /** @type {{worktree: boolean, files: {path:string}[]}} */ (
      await fctry.call("diff.files", { id: task })
    );
    if (!diff.worktree)
      throw fctry.error("conflict", `The worktree of ${task} is no longer available.`);
    return {
      id: detail.project_id,
      cwd: detail.worktree_path,
      paths: [...new Set([...diff.files.map((file) => file.path), ...paths])],
    };
  }
  fctry.commands.register({
    name: "feature-map.list",
    description:
      "List features, source coverage, verification status, affected features and uncovered changes for a project or task. Does not run drivers.",
    input: z.strictObject(scope),
    mcp: true,
    async handler(input) {
      const { id, cwd, paths } = await checkout(input);
      const { features, ...report } = await scan(cwd, paths);
      return {
        project: id,
        mode: mode(id),
        ...report,
        features: features.map((feature) => feature.summary),
      };
    },
  });
  fctry.commands.register({
    name: "feature-map.get",
    description:
      "Read one feature map, matching files, verification problems and the local command to run from the checkout root.",
    input: z.strictObject({
      ...scope,
      key: z.string().min(1).describe("Feature key from feature-map_list, like verify-app/search"),
    }),
    mcp: true,
    async handler(input) {
      const { cwd, paths } = await checkout(input);
      const { features } = await scan(cwd, paths, { key: input.key });
      const feature = features[0];
      if (!feature)
        throw fctry.error("not_found", `No map for ${input.key}. See feature-map_list.`);
      const verifier = join(fctry.plugin.dir, "verify.mjs").replaceAll("'", "'\\''");
      return {
        ...feature.summary,
        markdown: feature.markdown,
        files: feature.files,
        command: `node '${verifier}' ${feature.summary.key} --record`,
      };
    },
  });

  fctry.brief.register(async (context) => {
    const { task, project } = context;
    const action = instruction(context);
    const setting = mode(project.id);
    if (!action || setting === "off") return null;
    if (setting === "auto" && !(await hasMaps(task.worktree_path ?? project.repoPath))) return null;
    return `Read skill://feature-map/feature-map/SKILL.md with skill_read. Call feature-map_list with task ${task.id}. ${action}${setting === "required" ? " This project requires coverage of every changed source path." : ""}`;
  });

  fctry.gate.register({
    id: "check",
    async run({ project, cwd, changedFiles, signal }) {
      const setting = mode(project.id);
      if (setting === "off")
        return { status: "skip", lines: ["Feature map checks are off for this project."] };
      const optional = setting === "auto" && !touchesMaps(changedFiles);
      /** @type {GateCheckOutcome} */
      const noMaps = { status: "skip", lines: ["No feature maps."] };
      if (optional && !(await hasMaps(cwd))) return noMaps;
      const { features, problems, uncovered } = await scan(cwd, changedFiles, {
        gate: true,
        signal,
      });
      if (!features.length && !problems.length) {
        if (optional) return noMaps;
        problems.push(
          "No maps in .agents/skills/verify-*/features/. Restore the maps or add the first feature.",
        );
      }
      let verified = 0;
      for (const { summary: feature } of features) {
        if (feature.status === "invalid" || (feature.affected && feature.status !== "verified")) {
          problems.push(
            `${feature.key} (${feature.path}): ${feature.problems.join("; ") || feature.status}`,
          );
        } else if (feature.affected) verified++;
      }
      if (setting === "required")
        for (const path of uncovered) problems.push(`No feature covers ${path}`);
      if (problems.length)
        return {
          status: "fail",
          lines: problems,
          fix: "Use feature-map_list with this task, fix the maps and run the command from feature-map_get for each affected feature in the worktree.",
        };
      return {
        status: "pass",
        lines: [
          `${features.length} maps checked; ${verified} affected features verified; ${uncovered.length} uncovered changes.`,
        ],
      };
    },
  });
}
