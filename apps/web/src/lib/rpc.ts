import {
  rpcResponseSchema,
  type CommandInput,
  type CommandName,
  type CommandOutput,
  type ErrorCode,
} from "@fctry/core";
import { queryOptions, type QueryKey } from "@tanstack/react-query";

/** What the daemon answered instead of a result: `code`, `message` and the failed guard reasons. */
export class RpcError extends Error {
  readonly code: ErrorCode;
  readonly reasons: readonly string[];
  /** No answer from the daemon at all; asking again can help, unlike any answer it gave. */
  readonly unreachable: boolean;

  constructor(code: ErrorCode, message: string, reasons: readonly string[] = []) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.reasons = reasons;
    this.unreachable = message === DAEMON_UNREACHABLE;
  }
}

/** The sentence shown when the daemon does not answer at all. */
export const DAEMON_UNREACHABLE =
  'The fctry daemon is not reachable. Start it with "fctry up", then try again.';

/** Reads an `/api/rpc` body: the result, or the {@link RpcError} it carries. */
export function unwrapRpcBody(body: unknown, status: number): unknown {
  const parsed = rpcResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new RpcError("internal", `The daemon answered ${String(status)} without a result.`);
  }
  if (parsed.data.ok) return parsed.data.result;
  const { code, message, reasons = [] } = parsed.data.error;
  throw new RpcError(code, message, reasons);
}

/**
 * Runs a registry command as the human at the UI: `POST /api/rpc/<name>` with the input as body
 * and `x-fctry-actor: ui`. Resolves with the result; rejects with an {@link RpcError}.
 */
export async function rpc<N extends CommandName>(
  name: N,
  input: CommandInput<N>,
  signal?: AbortSignal,
): Promise<CommandOutput<N>> {
  let response: Response;
  try {
    response = await fetch(`/api/rpc/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-fctry-actor": "ui" },
      body: JSON.stringify(input),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new RpcError("internal", DAEMON_UNREACHABLE);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new RpcError(
      "internal",
      response.status >= 500
        ? DAEMON_UNREACHABLE
        : `The daemon answered ${String(response.status)} without a result.`,
    );
  }
  return unwrapRpcBody(body, response.status) as CommandOutput<N>;
}

/** The text of a failed action as the UI shows it: the message, then each reason on its line. */
export function errorText(error: unknown): string {
  if (error instanceof RpcError) return [error.message, ...error.reasons].join("\n");
  return error instanceof Error ? error.message : String(error);
}

/** The query key of a command: `[name, input]`. */
export function rpcKey<N extends CommandName>(name: N, input: CommandInput<N>): QueryKey {
  return [name, input];
}

/** TanStack Query options that read a command, keyed `[name, input]`. */
export function rpcQuery<N extends CommandName>(name: N, input: CommandInput<N>) {
  return queryOptions({
    queryKey: [name, input] as const,
    queryFn: ({ signal }) => rpc(name, input, signal),
  });
}
