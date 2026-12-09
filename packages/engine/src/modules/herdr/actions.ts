import { FctryError } from "@fctry/core";
import type { Engine } from "../../types.ts";
import {
  herdr,
  paneReadSchema,
  parseResult,
  requireEnabled,
  workspaceCreatedSchema,
} from "./connector.ts";

/** The UI line for a failed action whose terminal stays open. */
export const ACTION_FAILED_OPEN = "The command failed. Its terminal is still open in herdr.";

const EXIT_MARK = /fctry-exit:(\d+)/g;
const WAIT_TIMEOUT_MS = 120_000;

export interface HerdrActionResult {
  /** From the last `fctry-exit:<n>` in the pane; null when the command did not finish in time. */
  exitCode: number | null;
  /** The last 40 lines of the pane. */
  lines: string[];
  workspace: string;
  /** true when the command failed and its workspace was left open in herdr. */
  workspaceOpen: boolean;
}

/**
 * Runs a plugin action `via: "herdr"`: a workspace at `cwd` labelled `fctry action <task id>`,
 * `pane run <pane> "<command>; echo fctry-exit:$?"`, `pane wait-output` for the exit mark (120 s),
 * `pane read` of the last 40 lines; the workspace is closed when the command exited 0 and stays
 * open otherwise. `command` is the rendered, shell-quoted `run` of the action.
 */
export async function runHerdrAction(
  engine: Engine,
  opts: { cwd: string; taskId: string; command: string },
): Promise<HerdrActionResult> {
  await requireEnabled(engine.home);
  const created = parseResult(
    workspaceCreatedSchema,
    await herdr([
      "workspace",
      "create",
      "--cwd",
      opts.cwd,
      "--label",
      `fctry action ${opts.taskId}`,
      "--no-focus",
    ]),
    "workspace create",
  );
  const workspace = created.workspace.workspace_id;
  const pane = created.root_pane.pane_id;
  await herdr(["pane", "run", pane, `${opts.command}; echo fctry-exit:$?`]);
  let finished = true;
  try {
    await herdr(
      [
        "pane",
        "wait-output",
        pane,
        "--regex",
        "fctry-exit:[0-9]+",
        "--timeout",
        String(WAIT_TIMEOUT_MS),
      ],
      WAIT_TIMEOUT_MS + 10_000,
    );
  } catch (error) {
    if (!(error instanceof FctryError && error.code === "herdr_unavailable")) throw error;
    // The command did not finish in time: read what it printed and leave its terminal open.
    finished = false;
  }
  const read = parseResult(
    paneReadSchema,
    await herdr(["pane", "read", pane, "--source", "recent-unwrapped", "--lines", "40"]),
    "pane read",
  );
  const lines = read.read.text.replace(/\n+$/, "").split("\n").slice(-40);
  const last = finished ? [...read.read.text.matchAll(EXIT_MARK)].at(-1) : undefined;
  const exitCode = last?.[1] === undefined ? null : Number(last[1]);
  if (exitCode === 0) {
    await herdr(["workspace", "close", workspace]);
    return { exitCode, lines, workspace, workspaceOpen: false };
  }
  return { exitCode, lines, workspace, workspaceOpen: true };
}
