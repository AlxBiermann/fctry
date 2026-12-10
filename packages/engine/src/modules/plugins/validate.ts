import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  CARD_TEMPLATES,
  CORE_PLUGIN_ID,
  PLUGIN_MANIFEST_FILE,
  compareVersions,
  isBuiltinGuard,
  parseRef,
  pluginManifestSchema,
  processSchema,
  zodIssueLines,
} from "@fctry/core";
import type { PluginManifest, PluginValidation, Process, Stage } from "@fctry/core";
import { skillsRoot } from "../../engine.ts";
import type { Engine } from "../../types.ts";
import { dirNames, frontmatter, isFile } from "./files.ts";
import { tooOld } from "./host.ts";

type Problem = PluginValidation["problems"][number];

async function readJson(file: string): Promise<{ value: unknown } | { problem: string }> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    return {
      problem:
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? "does not exist"
          : `cannot be read: ${(error as Error).message}`,
    };
  }
  try {
    return { value: JSON.parse(text) as unknown };
  } catch (error) {
    return { problem: `is not valid JSON: ${(error as Error).message}` };
  }
}

/**
 * `plugin.validate`: the manifest schema, the id against the directory name, every referenced
 * file, each skill's frontmatter, and the processes and patches against known cards, guards,
 * skills, processes and id prefixes.
 */
export async function validatePlugin(engine: Engine, path: string): Promise<PluginValidation> {
  const dir = resolve(path);
  const problems: Problem[] = [];
  const add = (where: string, message: string) => {
    problems.push({ path: where, message });
  };

  const raw = await readJson(join(dir, PLUGIN_MANIFEST_FILE));
  if ("problem" in raw) {
    add(PLUGIN_MANIFEST_FILE, raw.problem);
    return { ok: false, problems };
  }
  const parsed = pluginManifestSchema.safeParse(raw.value);
  if (!parsed.success) {
    for (const line of zodIssueLines(parsed.error)) add(PLUGIN_MANIFEST_FILE, line);
    return { ok: false, problems };
  }
  const manifest = parsed.data;
  const id = manifest.id;
  if (
    manifest.minFctryVersion !== undefined &&
    compareVersions(engine.version, manifest.minFctryVersion) < 0
  ) {
    add(PLUGIN_MANIFEST_FILE, `minFctryVersion: ${tooOld(manifest, engine.version)}`);
  }
  if (id !== basename(dir)) {
    add(PLUGIN_MANIFEST_FILE, `id: ${id} must equal the directory name ${basename(dir)}`);
  }
  for (const file of [...(manifest.processes ?? []), manifest.server, manifest.ui]) {
    if (file !== undefined && !(await isFile(join(dir, file)))) add(file, "does not exist");
  }

  // Skills of this plugin.
  const ownSkills = new Set<string>();
  for (const name of await dirNames(join(dir, "skills"))) {
    const file = `skills/${name}/SKILL.md`;
    let text: string;
    try {
      text = await readFile(join(dir, file), "utf8");
    } catch {
      add(file, "does not exist");
      continue;
    }
    ownSkills.add(name);
    const fields = frontmatter(text);
    if (fields.name === undefined || fields.name === "")
      add(file, "needs a name in its frontmatter");
    else if (fields.name !== name) {
      add(file, `name: ${fields.name} must equal the directory name ${name}`);
    }
    if (fields.description === undefined || fields.description === "") {
      add(file, "needs a description in its frontmatter");
    }
  }

  if (manifest.entrySkill === true && !ownSkills.has(id)) {
    add(
      `skills/${id}/SKILL.md`,
      "does not exist; entrySkill needs the skill named like the plugin",
    );
  }

  const knownCard = (card: string) =>
    (CARD_TEMPLATES as readonly string[]).includes(card) ||
    Object.hasOwn(manifest.cards ?? {}, card);
  const knownGuard = (guard: string) =>
    isBuiltinGuard(guard) || guard.startsWith(`${id}:`) || engine.guards.has(guard);
  const knownSkill = async (ref: string) => {
    const target = parseRef(ref);
    if (target === null) return false;
    if (target.pluginId === id) return ownSkills.has(target.id);
    if (target.pluginId === CORE_PLUGIN_ID) {
      return isFile(join(engine.corePluginDir, "skills", target.id, "SKILL.md"));
    }
    return isFile(join(skillsRoot(engine.home), target.pluginId, target.id, "SKILL.md"));
  };
  const checkStage = async (stage: Stage, where: string) => {
    if (!knownCard(stage.card)) add(where, `card: unknown card ${stage.card}`);
    if (stage.skill !== null && !(await knownSkill(stage.skill))) {
      add(where, `skill: unknown skill ${stage.skill}`);
    }
  };

  // Processes of this plugin.
  const ownProcesses: Process[] = [];
  const registered = engine.processes.list();
  for (const file of manifest.processes ?? []) {
    const json = await readJson(join(dir, file));
    if ("problem" in json) continue; // reported above as a missing file, or here as bad JSON
    const process = processSchema.safeParse(json.value);
    if (!process.success) {
      for (const line of zodIssueLines(process.error)) add(file, line);
      continue;
    }
    ownProcesses.push(process.data);
    for (const [index, stage] of process.data.stages.entries()) {
      await checkStage(stage, `${file}#stages.${String(index)}`);
    }
    process.data.transitions.forEach((transition, index) => {
      for (const guard of transition.guards) {
        if (!knownGuard(guard)) {
          add(`${file}#transitions.${String(index)}`, `guards: unknown guard ${guard}`);
        }
      }
    });
    const prefix = process.data.idPrefix;
    const clash = registered.find(
      (info) => info.pluginId !== id && info.process.idPrefix === prefix,
    );
    if (clash !== undefined) add(file, `idPrefix: ${prefix} is already used by ${clash.ref}`);
    if (ownProcesses.filter((own) => own.idPrefix === prefix).length > 1) {
      add(file, `idPrefix: ${prefix} is used by another process of this plugin`);
    }
  }

  const knownProcess = (ref: string) => {
    const target = parseRef(ref);
    if (target === null) return false;
    if (target.pluginId === id) return ownProcesses.some((process) => process.id === target.id);
    return registered.some((info) => info.ref === ref);
  };
  await checkPatches(manifest, add, { knownProcess, knownSkill, knownGuard, checkStage });
  manifest.actions?.forEach((action, index) => {
    if (!knownProcess(action.appliesTo.process)) {
      add(
        `${PLUGIN_MANIFEST_FILE}#actions.${String(index)}`,
        `appliesTo.process: unknown process ${action.appliesTo.process}`,
      );
    }
  });
  return { ok: problems.length === 0, problems };
}

async function checkPatches(
  manifest: PluginManifest,
  add: (where: string, message: string) => void,
  known: {
    knownProcess(ref: string): boolean;
    knownSkill(ref: string): Promise<boolean>;
    knownGuard(id: string): boolean;
    checkStage(stage: Stage, where: string): Promise<void>;
  },
): Promise<void> {
  for (const [index, patch] of (manifest.patches ?? []).entries()) {
    const where = `${PLUGIN_MANIFEST_FILE}#patches.${String(index)}`;
    if (!known.knownProcess(patch.process)) add(where, `process: unknown process ${patch.process}`);
    for (const [stage, skill] of Object.entries(patch.stageSkills ?? {})) {
      if (skill !== null && !(await known.knownSkill(skill))) {
        add(where, `stageSkills.${stage}: unknown skill ${skill}`);
      }
    }
    for (const [at, insert] of (patch.insertStages ?? []).entries()) {
      const insertWhere = `${where}.insertStages.${String(at)}`;
      await known.checkStage(insert.stage, insertWhere);
      for (const guard of insert.guards) {
        if (!known.knownGuard(guard)) add(insertWhere, `guards: unknown guard ${guard}`);
      }
    }
  }
}
