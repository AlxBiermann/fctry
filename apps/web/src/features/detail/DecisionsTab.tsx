import type { Decision } from "@fctry/core";
import { Table } from "../../components/index.ts";
import type { DecisionList } from "./types.ts";

const KIND_WORDS: Readonly<Record<Decision["kind"], string>> = {
  decision: "decision",
  term: "term",
  adr: "ADR",
};

/** Decisions, terms and ADRs of a refine interview, newest first. */
export function DecisionsTab({ decisions }: { decisions: DecisionList | undefined }) {
  if (decisions === undefined) {
    return <p className="t-meta">Loading decisions.</p>;
  }
  const rows = [...decisions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <Table<Decision>
      caption="Decisions"
      rows={rows}
      rowKey={(decision) => decision.id}
      empty="No decision yet. The refine interview records each resolved question here."
      columns={[
        { key: "kind", header: "Kind", cell: (decision) => KIND_WORDS[decision.kind] },
        { key: "question", header: "Question", cell: (decision) => decision.question ?? "none" },
        { key: "answer", header: "Answer", cell: (decision) => decision.answer },
        { key: "ref", header: "Ref", machine: true, cell: (decision) => decision.ref ?? "none" },
      ]}
    />
  );
}
