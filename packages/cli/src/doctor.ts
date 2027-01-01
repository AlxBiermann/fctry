import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  definitions,
  errorRecordSchema,
  gateConfigViewSchema,
  projectSummarySchema,
} from "@fctry/core";
import { z } from "zod";
import { foreignMessage, lookupDaemon, notRunningMessage } from "./daemon.ts";
import { HARNESSES, detectHarnesses, harnessSetup } from "./harnesses.ts";
import type { SetupHarness } from "./harnesses.ts";
import type { CliActor } from "./actor.ts";
import { callRpc } from "./rpc.ts";
import { daemonPort, mcpUrl } from "./skills.ts";

type Env = Readonly<Record<string, string | undefined>>;

const run = promisify(execFile);

/** The oldest Node release fctry runs on (`node:sqlite`, type stripping). */
const MIN_NODE: readonly [number, number] = [24, 15];

/**
 * One line of the report; `info` lines do not fail the doctor. A `fail` or `info` line ends with
 * the next step.
 */
interface Line {
  state: "ok" | "fail" | "info";
  text: string;
}

const MARK = { ok: "✔", fail: "✖", info: "-" } as const;

async function versionOf(command: string, env: Env): Promise<string | null> {
  try {
    const { stdout } = await run(command, ["--version"], { env, timeout: 5_000 });
    return stdout.trim().split("\n")[0] ?? "";
  } catch {
    return null;
  }
}

function nodeLine(): Line {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  const ok = major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
  return ok
    ? { state: "ok", text: `node ${process.versions.node}` }
    : {
        state: "fail",
        text: `node ${process.versions.node}: fctry needs Node ${MIN_NODE.join(".")} or later. Install a newer Node.`,
      };
}

async function gateLines(url: string): Promise<Line[]> {
  const projects = z
    .array(projectSummarySchema)
    .parse(await callRpc(url, "project.list", {}, READER));
  if (projects.length === 0) {
    return [
      { state: "info", text: 'No project yet. Add a repository: "fctry project add <path>".' },
    ];
  }
  const lines: Line[] = [];
  for (const project of projects) {
    const view = gateConfigViewSchema.parse(
      await callRpc(url, "gate.config", { project: project.id }, READER),
    );
    const location = view.path ?? "local project settings";
    if (!view.exists) {
      lines.push({
        state: "info",
        text: `gate ${project.id}: No gate configured. Run "fctry gate init ${project.id}" or /fctry:gate ${project.id} in your agent to choose repository or user storage.`,
      });
    } else if (view.problems.length > 0 || view.config === null) {
      lines.push({
        state: "fail",
        text: [
          `gate ${project.id}: ${location} is invalid. Fix these problems:`,
          ...view.problems.map((p) => `    ${p}`),
        ].join("\n"),
      });
    } else {
      const count = view.config.checks.length;
      lines.push({
        state: "ok",
        text: `gate ${project.id}: ${String(count)} ${count === 1 ? "check" : "checks"} in ${location}`,
      });
    }
  }
  return lines;
}

/** The doctor only reads, so it never asks as a human. */
const READER: CliActor = { actor: "agent", why: null };

/** The fields of `plugin.list` the doctor reads. */
const pluginStateSchema = z.object({
  id: z.string(),
  state: z.string(),
  error: z.string().nullable(),
  approvalReason: z.string().nullish(),
});

/** A line per plugin that failed to load or waits for approval, else one line for all. */
async function pluginLines(url: string): Promise<Line[]> {
  const plugins = z.array(pluginStateSchema).parse(await callRpc(url, "plugin.list", {}, READER));
  const lines: Line[] = [];
  for (const plugin of plugins) {
    if (plugin.state === "error") {
      lines.push({
        state: "fail",
        text: `plugin ${plugin.id}: ${plugin.error ?? "failed to load"}. Fix it, then run "fctry plugin reload ${plugin.id}".`,
      });
    } else if (plugin.state === "needs_approval") {
      const reason = plugin.approvalReason == null ? "" : ` ${plugin.approvalReason}`;
      lines.push({
        state: "info",
        text: `plugin ${plugin.id} waits for approval.${reason} Check its files on the Plugins page, then approve it there or with "fctry plugin approve ${plugin.id}".`,
      });
    }
  }
  if (lines.length === 0) {
    const enabled = plugins.filter((plugin) => plugin.state === "enabled").length;
    lines.push({ state: "ok", text: `plugins: ${String(enabled)} enabled, none with problems` });
  }
  // Check only the chosen client, through the enabled plugin and the daemon's PATH.
  if (plugins.some((plugin) => plugin.id === "herdr" && plugin.state === "enabled")) {
    const { enabled, client, available, version } = definitions["herdr.status"].output.parse(
      await callRpc(url, "herdr.status", {}, READER),
    );
    if (enabled) {
      lines.push(
        available
          ? {
              state: "ok",
              text: version?.startsWith(client)
                ? version
                : [client, version].filter(Boolean).join(" "),
            }
          : {
              state: "info",
              text: `Check ${client === "herdr-app" ? "herdr-app and hc" : "herdr"} on the daemon's PATH or choose another client in Settings.`,
            },
      );
    }
  }
  return lines;
}

async function errorLine(url: string): Promise<Line> {
  const errors = z.array(errorRecordSchema).parse(await callRpc(url, "error.list", {}, READER));
  if (errors.length === 0) return { state: "ok", text: "no open errors" };
  const count = errors.length === 1 ? "1 open error" : `${String(errors.length)} open errors`;
  return {
    state: "info",
    text: `${count}. See "fctry error list"; mark one handled with "fctry error resolve <id>".`,
  };
}

/** A line per harness found: are its entry skills there, is the fctry MCP server at `url`. */
async function harnessLines(url: string, env: Env): Promise<Line[]> {
  const detected = detectHarnesses(env);
  const lines: Line[] = [];
  let ready = 0;
  for (const id of detected) {
    const line = await harnessLine(id, url, env);
    if (line.state === "ok") ready += 1;
    lines.push(line);
  }
  if (ready === 0) {
    lines.push({
      state: "fail",
      text: 'No agent harness is set up for fctry, so agents do not see it. Run "fctry setup".',
    });
  }
  return lines;
}

async function harnessLine(id: SetupHarness, url: string, env: Env): Promise<Line> {
  const { title } = HARNESSES[id];
  const fix = `Run "fctry setup --harness ${id}".`;
  const { skills, mcp } = await harnessSetup(id, env);
  if (!skills && (mcp.kind === "missing" || mcp.kind === "unknown")) {
    return { state: "info", text: `${title}: not set up for fctry. ${fix}` };
  }
  if (mcp.kind === "url" && mcp.url !== url) {
    return {
      state: "fail",
      text: `${title}: the MCP server points to ${mcp.url}, the daemon serves ${url}. ${fix}`,
    };
  }
  if (mcp.kind === "missing") {
    return { state: "fail", text: `${title}: the fctry MCP server is not registered. ${fix}` };
  }
  if (!skills)
    return { state: "fail", text: `${title}: the fctry entry skills are missing. ${fix}` };
  if (mcp.kind === "unknown") {
    const where = mcp.file ?? "its MCP config";
    return {
      state: "info",
      text: `${title}: entry skills set up; fctry cannot read ${where}. Check that it has the fctry MCP server at ${url} ("fctry mcp config" prints it).`,
    };
  }
  const server = mcp.kind === "url" ? mcp.url : "over stdio (fctry mcp)";
  return { state: "ok", text: `${title}: entry skills and the MCP server ${server}` };
}

/** `fctry doctor`: the report text and whether every required item passed. */
export async function doctor(env: Env): Promise<{ text: string; ok: boolean }> {
  const lines: Line[] = [nodeLine()];
  const git = await versionOf("git", env);
  lines.push(
    git === null
      ? { state: "fail", text: "git was not found on PATH. Install git." }
      : { state: "ok", text: git },
  );
  const { running: daemon, foreign } = await lookupDaemon(env);
  lines.push(
    daemon === null
      ? { state: "fail", text: foreign === null ? notRunningMessage : foreignMessage(foreign) }
      : {
          state: "ok",
          text: `daemon ${daemon.url} (version ${daemon.health.version}, pid ${String(daemon.health.pid)})`,
        },
  );
  const port = daemon === null ? await daemonPort(env) : Number(new URL(daemon.url).port);
  lines.push(...(await harnessLines(mcpUrl(port), env)));
  if (daemon !== null) {
    lines.push(...(await pluginLines(daemon.url)), await errorLine(daemon.url));
    lines.push(...(await gateLines(daemon.url)));
  }
  return {
    text: lines.map((line) => `${MARK[line.state]} ${line.text}`).join("\n"),
    ok: lines.every((line) => line.state !== "fail"),
  };
}
