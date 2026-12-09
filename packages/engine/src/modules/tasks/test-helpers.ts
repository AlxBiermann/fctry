import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Actor, Task } from "@fctry/core";
import { createEngine, settled } from "../../engine.ts";
import type { Engine, EngineModule } from "../../types.ts";
import { tasksModule } from "./index.ts";

export const CORE_PLUGIN_DIR = resolve(import.meta.dirname, "../../../../../plugins/core");

export const SPEC = [
  "## Goal",
  "Demo",
  "",
  "## Scope",
  "`src/**`",
  "",
  "## Proof criteria",
  "- **P1** ok file exists: `test -f ok.txt` exits 0",
  "",
].join("\n");

export function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

export interface Fixture {
  root: string;
  home: string;
  repo: string;
  engine: Engine;
  call<T = unknown>(name: string, input: unknown, actor?: Actor): Promise<T>;
  /** Puts a task in `stage` the way a transition would (stage and `task.stage_changed`). */
  moveTo(id: string, stage: string): Task;
  cleanup(): Promise<void>;
}

/** A temp home and a temp git repository `demo` with one commit on `main`. */
export async function fixture(modules: EngineModule[] = [tasksModule]): Promise<Fixture> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "fctry-tasks-")));
  const home = join(root, "home");
  const repo = join(root, "demo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  gitIn(repo, "config", "user.email", "test@example.com");
  gitIn(repo, "config", "user.name", "Test");
  writeFileSync(join(repo, "README.md"), "demo\n");
  gitIn(repo, "add", ".");
  gitIn(repo, "commit", "-q", "-m", "init");
  const engine = await createEngine({ home, corePluginDir: CORE_PLUGIN_DIR, modules });
  return {
    root,
    home,
    repo,
    engine,
    async call<T>(name: string, input: unknown, actor: Actor = "cli") {
      const result = (await engine.invoke(name, input, actor)) as T;
      await settled(engine);
      return result;
    },
    moveTo(id, stage) {
      return engine.store.transaction(() => {
        const task = engine.store.tasks.get(id);
        if (task === null) throw new Error(`no task ${id}`);
        engine.emit({
          projectId: task.project_id,
          taskId: id,
          type: "task.stage_changed",
          actor: "system",
          data: { from: task.stage, to: stage, forced: true },
        });
        return engine.store.tasks.update(id, { stage });
      });
    },
    async cleanup() {
      await engine.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
