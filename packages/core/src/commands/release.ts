import { z } from "zod";
import { releaseStatusSchema } from "../release.ts";
import { commandGroup, defineCommand } from "./define.ts";

export const releaseCommands = commandGroup(
  defineCommand({
    name: "release.status",
    description: "Read the running fctry version and the newest release on npm.",
    input: z.strictObject({
      force: z
        .boolean()
        .optional()
        .describe("Ask the npm registry now instead of reusing the answer of the last day"),
    }),
    output: releaseStatusSchema,
    mcp: false,
  }),
);
