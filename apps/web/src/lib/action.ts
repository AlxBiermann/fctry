import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { KeyPrefix } from "./events.ts";
import { errorText } from "./rpc.ts";

export interface Action {
  /** Runs `work`; a failure is kept in `error` instead of being thrown. */
  run: (work: () => Promise<unknown>) => void;
  /**
   * Runs `work` for a page that shows its own failure: rejects with an `Error` whose message is
   * the daemon's message and reasons.
   */
  runAsync: (work: () => Promise<unknown>) => Promise<void>;
  pending: boolean;
  /** What went wrong with the last run, as one or more sentences; null after a success. */
  error: string | null;
}

/**
 * A human action against the daemon. After a success the queries under `refresh` are refetched
 * at once, so the page does not wait for the event stream.
 */
export function useAction(refresh: readonly KeyPrefix[]): Action {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        throw new Error(errorText(error), { cause: error });
      }
    },
    onSuccess: () => Promise.all(refresh.map((queryKey) => client.invalidateQueries({ queryKey }))),
  });
  const { mutate, mutateAsync } = mutation;
  const run = useCallback(
    (work: () => Promise<unknown>) => {
      mutate(work);
    },
    [mutate],
  );
  const runAsync = useCallback(
    async (work: () => Promise<unknown>) => {
      await mutateAsync(work);
    },
    [mutateAsync],
  );
  return {
    run,
    runAsync,
    pending: mutation.isPending,
    error: mutation.error === null ? null : mutation.error.message,
  };
}
