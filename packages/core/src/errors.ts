import { z } from "zod";

export const ERROR_CODES = [
  "invalid_input",
  "not_found",
  "guard_failed",
  "conflict",
  "forbidden_actor",
  "herdr_unavailable",
  "plugin_error",
  "internal",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export const errorCodeSchema = z.enum(ERROR_CODES);

/** The HTTP status `/api/rpc` answers with for each error code. */
export const ERROR_HTTP_STATUS: Readonly<Record<ErrorCode, number>> = {
  invalid_input: 400,
  not_found: 404,
  guard_failed: 409,
  conflict: 409,
  forbidden_actor: 403,
  herdr_unavailable: 503,
  plugin_error: 500,
  internal: 500,
};

export const errorBodySchema = z.strictObject({
  code: errorCodeSchema,
  message: z.string(),
  reasons: z.array(z.string()).optional(),
});
export type ErrorBody = z.infer<typeof errorBodySchema>;

/** The body of every `/api/rpc/<name>` response. */
export const rpcResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ ok: z.literal(false), error: errorBodySchema }),
]);
export type RpcResponse = z.infer<typeof rpcResponseSchema>;

/** An error every surface (HTTP, MCP, CLI) reports as `<code>: <message>` plus its reasons. */
export class FctryError extends Error {
  readonly code: ErrorCode;
  readonly reasons: readonly string[] | undefined;

  constructor(code: ErrorCode, message: string, reasons?: readonly string[]) {
    super(message);
    this.name = "FctryError";
    this.code = code;
    this.reasons = reasons;
  }

  toBody(): ErrorBody {
    return this.reasons === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, reasons: [...this.reasons] };
  }
}

export function isFctryError(value: unknown): value is FctryError {
  return value instanceof FctryError;
}

/** `error` as `<dotted.path>: <message>` lines; an issue at the root has no path prefix. */
export function zodIssueLines(error: z.ZodError): string[] {
  return error.issues.map((issue) =>
    issue.path.length === 0
      ? issue.message
      : `${issue.path.map((part) => String(part)).join(".")}: ${issue.message}`,
  );
}

/** The `invalid_input` error for a failed parse: its message is the issue lines. */
export function invalidInput(error: z.ZodError): FctryError {
  return new FctryError("invalid_input", zodIssueLines(error).join("\n"));
}

/** Error text as MCP and the CLI print it: `<code>: <message>` then one reason per line. */
export function formatErrorBody(body: ErrorBody): string {
  return [`${body.code}: ${body.message}`, ...(body.reasons ?? [])].join("\n");
}
