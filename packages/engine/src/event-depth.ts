import { AsyncLocalStorage } from "node:async_hooks";

/**
 * How many plugin events led to the work running now: set while a plugin listener handles an
 * event (and for everything it awaits), and for an HTTP request a hook sent on behalf of one.
 * A plugin event emitted inside is one deeper; unset means no chain.
 */
export const handlingDepth = new AsyncLocalStorage<number>();

/** Runs `fn` as part of a chain of plugin events `depth` deep (a hook's request back to fctry). */
export function withEventDepth<T>(depth: number, fn: () => T): T {
  return handlingDepth.run(depth, fn);
}
