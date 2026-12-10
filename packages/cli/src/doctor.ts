import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gateConfigViewSchema, projectSummarySchema } from "@fctry/core";
import { z } from "zod";
import { findDaemon, notRunningMessage } from "./daemon.ts";
import { callRpc } from "./rpc.ts";

type Env = Readonly<Record<string, string | undefined>>;

const run = promisify(execFile);

/** The oldest Node release fctry runs on (`node:sqlite`, type stripping). */
const MIN_NODE: readonly [number, number] = [24, 15];

/** One line of the report; `info` lines do not fail the doctor. */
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
        text: `node ${process.versions.node}: fctry needs Node ${MIN_NODE.join(".")} or later`,
      };
}

async function gateLines(url: string): Promise<Line[]> {
  const projects = z.array(projectSummarySchema).parse(await callRpc(url, "project.list", {}));
  const lines: Line[] = [];
  for (const project of projects) {
    const view = gateConfigViewSchema.parse(
      await callRpc(url, "gate.config", { project: project.id }),
    );
    if (!view.exists) {
      lines.push({
        state: "info",
        text: `gate ${project.id}: No .fctry/gate.json in this repository.`,
      });
    } else if (view.problems.length > 0 || view.config === null) {
      lines.push({
        state: "fail",
        text: [
          `gate ${project.id}: ${view.path} is invalid`,
          ...view.problems.map((p) => `    ${p}`),
        ].join("\n"),
      });
    } else {
      const count = view.config.checks.length;
      lines.push({
        state: "ok",
        text: `gate ${project.id}: ${String(count)} ${count === 1 ? "check" : "checks"} in ${view.path}`,
      });
    }
  }
  return lines;
}

/** `fctry doctor`: the report text and whether every required item passed. */
export async function doctor(env: Env): Promise<{ text: string; ok: boolean }> {
  const lines: Line[] = [nodeLine()];
  const git = await versionOf("git", env);
  lines.push(
    git === null
      ? { state: "fail", text: "git was not found on PATH" }
      : { state: "ok", text: git },
  );
  const daemon = await findDaemon(env);
  lines.push(
    daemon === null
      ? { state: "fail", text: notRunningMessage }
      : {
          state: "ok",
          text: `daemon ${daemon.url} (version ${daemon.health.version}, pid ${String(daemon.health.pid)})`,
        },
  );
  const herdr = await versionOf("herdr", env);
  lines.push(
    herdr === null
      ? { state: "info", text: "herdr was not found on PATH (optional)" }
      : { state: "ok", text: `herdr ${herdr.replace(/^herdr\s+/i, "")}` },
  );
  const [app, core] = await Promise.all([versionOf("herdr-app", env), versionOf("hc", env)]);
  lines.push(
    app === null || core === null
      ? { state: "info", text: "herdr-app or hc was not found on PATH (optional)" }
      : { state: "ok", text: `${app || "herdr-app"} with ${core || "hc"}` },
  );
  if (daemon !== null) lines.push(...(await gateLines(daemon.url)));
  return {
    text: lines.map((line) => `${MARK[line.state]} ${line.text}`).join("\n"),
    ok: lines.every((line) => line.state !== "fail"),
  };
}
