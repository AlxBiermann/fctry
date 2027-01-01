import { z } from "zod";
import { nonBlankSchema, timestampSchema } from "../schemas/common.ts";
import { commandGroup, defineCommand } from "./define.ts";

const operator = { human: true, mcp: false } as const;
const connection = z.strictObject({
  endpoint: z.string().nullable(),
  status: z.enum(["disconnected", "pending", "connected", "expired", "error"]),
  expiresAt: timestampSchema.nullable(),
  message: z.string().nullable(),
});

export const t3Commands = commandGroup(
  defineCommand({
    ...operator,
    name: "t3.status",
    description: "Show this daemon’s T3 Code sign-in without contacting T3.",
    input: z.strictObject({}),
    output: connection,
  }),
  defineCommand({
    ...operator,
    name: "t3.connect",
    description: "Sign in to T3 Code on this machine. Open the returned address to approve access.",
    input: z.strictObject({
      endpoint: nonBlankSchema.describe(
        "The local MCP URL from T3 Code, Settings → Sharing & access",
      ),
    }),
    positional: ["endpoint"],
    output: z.strictObject({ url: z.string(), expiresAt: timestampSchema }),
    text: ({ url }) => `Open this link to approve fctry in T3 Code.\n${url}`,
  }),
  defineCommand({
    ...operator,
    name: "t3.check",
    description:
      "Check T3 Code access, matching project folders and available models. This starts no threads.",
    input: z.strictObject({}),
    output: z.strictObject({
      matched: z.array(z.string()),
      missing: z.array(z.string()),
      needsModel: z.array(z.string()),
      providers: z.array(
        z.strictObject({
          id: z.string(),
          name: z.string(),
          models: z.array(z.strictObject({ id: z.string(), name: z.string() })),
        }),
      ),
    }),
  }),
  defineCommand({
    ...operator,
    name: "t3.disconnect",
    description: "Cancel sign-in or remove the saved T3 Code connection on this machine.",
    input: z.strictObject({}),
    output: connection,
  }),
);
