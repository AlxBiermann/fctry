import { RpcError } from "../../lib/rpc.ts";
import { ActionError } from "../settings/AdminLayout.tsx";

/** What the UI says when a herdr call finds no herdr: what happened and the fix. */
export const HERDR_UNREACHABLE = "herdr is not reachable. Start herdr, then launch again.";

/**
 * Runs a call that goes through herdr. A `herdr_unavailable` answer becomes the fixed sentence,
 * followed on its own line by herdr's message; every other failure passes through unchanged.
 */
export async function viaHerdr<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (
      error instanceof RpcError &&
      error.code === "herdr_unavailable" &&
      !error.message.startsWith("Enable the herdr plugin")
    ) {
      throw new Error(`${HERDR_UNREACHABLE}\n${error.message}`, { cause: error });
    }
    throw error;
  }
}

/** The text of a herdr failure split into the sentence and herdr's own message; null otherwise. */
export function herdrFailure(message: string): { sentence: string; detail: string } | null {
  if (!message.startsWith(`${HERDR_UNREACHABLE}\n`)) return null;
  return { sentence: HERDR_UNREACHABLE, detail: message.slice(HERDR_UNREACHABLE.length + 1) };
}

/**
 * A failed launch, focus or action. herdr's own message shows as a quiet second line under the
 * fixed sentence; any other failure shows as {@link ActionError} does.
 */
export function LaunchError({ message }: { message: string | null | undefined }) {
  if (message === null || message === undefined || message === "") return null;
  const herdr = herdrFailure(message);
  if (herdr === null) return <ActionError message={message} />;
  return (
    <div>
      <ActionError message={herdr.sentence} />
      <p className="t-meta">{herdr.detail}</p>
    </div>
  );
}

/** The first line of a failure, for places that show one sentence only (the detail header). */
export function errorSentence(message: string | null): string | null {
  return message === null ? null : (herdrFailure(message)?.sentence ?? message);
}
