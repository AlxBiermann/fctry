/** The Web Lock the notifying fctry tab holds; locks are per origin, so per daemon. */
export const NOTIFIER_LOCK = "fctry-notifier";

/** The part of `navigator.locks` the election uses. */
export interface Locks {
  request(
    name: string,
    options: { signal: AbortSignal },
    callback: () => Promise<void>,
  ): Promise<unknown>;
}

/**
 * Elects the one fctry tab that notifies: the tab holding {@link NOTIFIER_LOCK}. The other tabs
 * wait for it; when the holder closes, the next one gets it and `onLeader` runs there. Without
 * Web Locks every tab notifies. Returns the function that leaves the election.
 */
export function electNotifier(locks: Locks | undefined, onLeader: () => void): () => void {
  if (locks === undefined) {
    onLeader();
    return () => undefined;
  }
  const controller = new AbortController();
  const { signal } = controller;
  locks
    .request(NOTIFIER_LOCK, { signal }, () => {
      onLeader();
      const { promise, resolve } = Promise.withResolvers<undefined>();
      signal.addEventListener("abort", () => {
        resolve(undefined);
      });
      return promise;
    })
    .catch((error: unknown) => {
      // Leaving while still waiting rejects the request with `AbortError`.
      if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
    });
  return () => {
    controller.abort();
  };
}
