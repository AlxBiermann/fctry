import type { Locks } from "./leader.ts";

/** Fake Web Locks whose grants a test runs itself: {@link FakeLocks.deliver}. */
export interface FakeLocks extends Locks {
  /** Runs the callbacks of the requests granted so far. */
  deliver(): void;
}

/**
 * One origin's exclusive Web Locks, shared by the tabs of a test. As in a browser, a granted
 * request's callback runs later, never inside `request` or a release: in a microtask, or, with
 * `manual`, only on {@link FakeLocks.deliver}, so a test can leave between grant and callback.
 */
export function fakeLocks({ manual = false }: { manual?: boolean } = {}): FakeLocks {
  const held = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();
  const granted: (() => void)[] = [];

  /** Gives `name` to a request; its callback runs later and the lock is released after it. */
  function grant(name: string, callback: () => Promise<void>): Promise<void> {
    held.add(name);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const invoke = () => {
      resolve(undefined);
    };
    if (manual) granted.push(invoke);
    else queueMicrotask(invoke);
    return promise.then(callback).finally(() => {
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
      // Like Web Locks, the signal only withdraws a request still in line.
      signal.addEventListener("abort", () => {
        const index = queue.indexOf(run);
        if (index === -1) return;
        queue.splice(index, 1);
        reject(new DOMException("The request was aborted.", "AbortError"));
      });
      return promise;
    },
    deliver() {
      for (const invoke of granted.splice(0)) invoke();
    },
  };
}

/** Lets every pending promise callback and microtask run (lock grants, releases, relays). */
export function settle(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  setImmediate(resolve, undefined);
  return promise;
}
