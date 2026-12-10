import { describe, expect, it } from "vitest";
import { electNotifier, type Locks } from "./leader.ts";

/** One origin's exclusive Web Locks, shared by the tabs of a test. */
function fakeLocks(): Locks {
  const held = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();

  function grant(name: string, callback: () => Promise<void>): Promise<void> {
    held.add(name);
    return callback().finally(() => {
      held.delete(name);
      waiting.get(name)?.shift()?.();
    });
  }

  return {
    request(name, { signal }, callback) {
      if (!held.has(name)) return grant(name, callback);
      const { promise, resolve, reject } = Promise.withResolvers<undefined>();
      const run = () => {
        grant(name, callback).then(() => {
          resolve(undefined);
        }, reject);
      };
      const queue = waiting.get(name) ?? [];
      queue.push(run);
      waiting.set(name, queue);
      signal.addEventListener("abort", () => {
        const index = queue.indexOf(run);
        if (index === -1) return;
        queue.splice(index, 1);
        reject(new DOMException("The request was aborted.", "AbortError"));
      });
      return promise;
    },
  };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
}

describe("electNotifier", () => {
  it("makes one of two tabs the notifier and hands over when it closes", async () => {
    const locks = fakeLocks();
    const leaders: string[] = [];
    const leaveFirst = electNotifier(locks, () => leaders.push("first"));
    const leaveSecond = electNotifier(locks, () => leaders.push("second"));
    await settle();
    expect(leaders).toEqual(["first"]);

    leaveFirst();
    await settle();
    expect(leaders).toEqual(["first", "second"]);
    leaveSecond();
  });

  it("lets a waiting tab leave without ever becoming the notifier", async () => {
    const locks = fakeLocks();
    const leaders: string[] = [];
    const leaveFirst = electNotifier(locks, () => leaders.push("first"));
    const leaveSecond = electNotifier(locks, () => leaders.push("second"));
    leaveSecond();
    await settle();
    leaveFirst();
    const leaveThird = electNotifier(locks, () => leaders.push("third"));
    await settle();
    expect(leaders).toEqual(["first", "third"]);
    leaveThird();
  });

  it("makes every tab the notifier without Web Locks", () => {
    const leaders: string[] = [];
    electNotifier(undefined, () => leaders.push("only"));
    expect(leaders).toEqual(["only"]);
  });
});
