import {
  definitions,
  gateViewSchema,
  proofListSchema,
  reviewViewSchema,
  specViewSchema,
  taskDetailSchema,
} from "@fctry/core";
import { describe, expect, it } from "vitest";
import { DETAIL_FIXTURES } from "./fixtures.ts";

describe("detail fixtures", () => {
  it.each(DETAIL_FIXTURES.map((fixture) => [fixture.id, fixture] as const))(
    "%s parses with the core schemas",
    (_id, fixture) => {
      expect(() => taskDetailSchema.parse(fixture.task)).not.toThrow();
      const { spec, decisions, diffFiles, diffFile, gate, proofs, review } = fixture.data;
      if (spec !== undefined) specViewSchema.parse(spec);
      if (decisions !== undefined) definitions["decision.list"].output.parse(decisions);
      if (diffFiles !== undefined) definitions["diff.files"].output.parse(diffFiles);
      if (diffFile !== undefined) definitions["diff.file"].output.parse(diffFile);
      if (gate !== undefined) gateViewSchema.parse(gate);
      if (proofs !== undefined) proofListSchema.parse(proofs);
      if (review !== undefined) reviewViewSchema.parse(review);
    },
  );
});
