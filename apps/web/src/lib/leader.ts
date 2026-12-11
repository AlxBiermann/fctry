/** The part of `navigator.locks` an election uses. */
export interface Locks {
  request(
    name: string,
    options: { signal: AbortSignal },
    callback: () => Promise<void>,
  ): Promise<unknown>;
}

/**
 * Elects one fctry tab for `name`: the tab holding the Web Lock `name`. Locks are per origin, so
 * per daemon. The other tabs wait for it; when the holder leaves or closes, the next one gets it
 * and `onLeader` runs there. Without Web Locks every tab leads. Returns the function that leaves
 * the election.
 */
export function elect(locks: Locks | undefined, name: string, onLeader: () => void): () => void {
  if (locks === undefined) {
    onLeader();
    return () => undefined;
  }
  const controller = new AbortController();
  const { signal } = controller;
  locks
    .request(name, { signal }, () => {
      // A grant that arrives after leaving releases the lock at once: Web Locks ignore the
      // signal once a request is granted.
      if (signal.aborted) return Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<undefined>();
      // Listening before `onLeader` also releases the lock when `onLeader` leaves at once.
      signal.addEventListener("abort", () => {
        resolve(undefined);
      });
      onLeader();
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

/**
 * {@link elect}, left while the page is hidden. On `pagehide` the tab leaves and `onLost` runs:
 * a page kept in the back/forward cache would otherwise keep the lock, or its place in line,
 * while it cannot act. Restored from that cache (`pageshow` with `persisted`), it stands again.
 * Returns the function that leaves for good.
 */
export function electWhileShown(
  locks: Locks | undefined,
  name: string,
  onLeader: () => void,
  onLost: () => void,
): () => void {
  let leave: (() => void) | null = elect(locks, name, onLeader);
  function onPageHide(): void {
    if (leave === null) return;
    leave();
    leave = null;
    onLost();
  }
  function onPageShow(event: PageTransitionEvent): void {
    if (event.persisted && leave === null) leave = elect(locks, name, onLeader);
  }
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  return () => {
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    leave?.();
    leave = null;
  };
}
