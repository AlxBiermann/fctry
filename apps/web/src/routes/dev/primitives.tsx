import { createFileRoute, notFound } from "@tanstack/react-router";
import { LAMP_STATES } from "@fctry/core";
import { useState, type ReactNode } from "react";
import {
  AttentionList,
  AttentionRow,
  Button,
  Card,
  Field,
  Input,
  Kv,
  Lamp,
  LampBoard,
  MachinePanel,
  Markdown,
  RateBar,
  Select,
  StageLine,
  Table,
  Tabs,
  TextButton,
  Textarea,
  VerdictBar,
  textButtonClassName,
  type LampCheck,
  type VerdictFill,
} from "../../components/index.ts";
import { Sidebar } from "../../shell/index.ts";

// Development only: every primitive in every state, for design review.
export const Route = createFileRoute("/dev/primitives")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) notFound({ throw: true });
  },
  component: Primitives,
});

const BUILD_STAGES = [
  { id: "ready", title: "Ready" },
  { id: "building", title: "Building" },
  { id: "validating", title: "Validating" },
  { id: "reviewing", title: "Reviewing" },
  { id: "pr", title: "PR" },
  { id: "merged", title: "Merged" },
];

const RED_CHECKS: LampCheck[] = [
  { id: "typecheck", state: "ok" },
  { id: "lint", state: "fail" },
  { id: "test", state: "ok" },
  { id: "docs-links", state: "skip" },
  { id: "dependabot:audit", state: "run" },
  { id: "proofs", state: "wait" },
];

const GREEN_CHECKS: LampCheck[] = [
  { id: "typecheck", state: "ok" },
  { id: "lint", state: "ok" },
  { id: "test", state: "ok" },
  { id: "docs-links", state: "skip" },
  { id: "proofs", state: "ok" },
];

const REPORT = `✔ typecheck
✖ lint
  src/retry.ts:14:3  'attempt' is never reassigned. Use 'const' instead  prefer-const
fix: pnpm lint --fix
✔ test
✔ docs-links
✖ proofs
  P2 retry stops after three attempts: exit 1, expected 0
gate: RED (lint, proofs)`;

const DIFF = `@@ -10,7 +10,9 @@ export async function fetchWithRetry(url: string) {
-  let attempt = 0;
+  const attempts = 3;
+  for (let attempt = 0; attempt < attempts; attempt++) {
     const response = await fetch(url);`;

const MARKDOWN = `## Goal

Retry a request **three times** on a timeout, then report the failure with the [request id](https://example.com/docs).

## Scope

- \`src/retry.ts\`
- \`src/retry.test.ts\`
  - nested item

1. First step
2. Second step

> A quoted note from the ticket.

| Criterion | Kind |
| --- | --- |
| P1 | command |
| P2 | screenshot |

\`\`\`ts
await fetchWithRetry(url);
\`\`\`

<script>alert("raw HTML is dropped")</script><b>raw bold is dropped too</b>

[unsafe link](javascript:alert(1))`;

interface FillSample {
  fill: VerdictFill;
  text: string;
  machine: boolean;
  aside?: string;
}

const RED_FILL: FillSample = {
  fill: "hold",
  text: "gate: RED (lint, proofs)",
  machine: true,
  aside: "fix round 1 of 2",
};

const FILLS: readonly FillSample[] = [
  RED_FILL,
  {
    fill: "hold",
    text: "Needs you: Review still requests changes after 2 fix rounds",
    machine: false,
  },
  { fill: "go", text: "Merged 3 h ago", machine: false },
  { fill: "surface-2", text: "Paused 2 h ago by claude", machine: false },
  {
    fill: "neutral",
    text: "Building: Fix the findings of review round 1, then advance to validating.",
    machine: false,
  },
];

interface Row {
  check: string;
  runs: number;
  red: number | null;
}

const ROWS: Row[] = [
  { check: "lint", runs: 42, red: 0.31 },
  { check: "test", runs: 42, red: 0.12 },
  { check: "dependabot:audit", runs: 4, red: null },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      style={{
        display: "grid",
        gap: "1rem",
        paddingBlock: "2rem",
        borderTop: "1px solid var(--line)",
      }}
    >
      <h2 className="t-object">{title}</h2>
      {children}
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "1rem 2rem", alignItems: "center" }}>
      {children}
    </div>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(16rem, 1fr))",
        gap: "0.75rem",
      }}
    >
      {children}
    </div>
  );
}

function Primitives() {
  const [fillIndex, setFillIndex] = useState(0);
  const [tab, setTab] = useState("ticket");
  const [stage, setStage] = useState(2);
  const [project, setProject] = useState<string | null>("aletha");
  const live = FILLS[fillIndex % FILLS.length] ?? RED_FILL;

  return (
    <div style={{ display: "grid", gap: "0.5rem", maxWidth: "72rem" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "start",
          gap: "1rem",
        }}
      >
        <h1 className="t-view">Primitives</h1>
        <Button>Start build</Button>
      </div>
      <p className="t-meta">
        Development view. Every primitive in every state, in the current theme.
      </p>

      <Section title="Type">
        <p className="t-view">View title, Archivo at 66% width</p>
        <p className="t-object">Object title at 1.25rem</p>
        <p className="t-body">Body at 1.0625rem: plain declarative sentences in sentence case.</p>
        <p className="t-card">Card body and tables at 0.9375rem.</p>
        <p className="t-meta">Meta at 0.8125rem in the quiet colour.</p>
        <p className="mono">fctry/b-14-retry-on-timeout</p>
      </Section>

      <Section title="Lamps">
        <Row>
          {LAMP_STATES.map((state) => (
            <span
              key={state}
              className="t-card"
              style={{ display: "inline-flex", gap: "0.5rem", alignItems: "center" }}
            >
              <Lamp state={state} label="check" />
              {state}
            </span>
          ))}
          <span
            className="t-card"
            style={{ display: "inline-flex", gap: "0.5rem", alignItems: "center" }}
          >
            <Lamp state="ok" label="check" green />
            ok, gate green
          </span>
        </Row>
      </Section>

      <Section title="Lamp board">
        <p className="t-meta">Gate red, one check running.</p>
        <LampBoard checks={RED_CHECKS} green={false} />
        <p className="t-meta">Gate green: every ok lamp turns green.</p>
        <LampBoard checks={GREEN_CHECKS} green />
        <p className="t-meta">Compact strips.</p>
        <Row>
          <LampBoard variant="strip" checks={RED_CHECKS} green={false} />
          <LampBoard variant="strip" checks={GREEN_CHECKS} green />
        </Row>
        <MachinePanel caption="gate run 7" badge="failed" tone="hold">
          <LampBoard checks={RED_CHECKS} green={false} />
        </MachinePanel>
      </Section>

      <Section title="Verdict bar">
        {FILLS.map((item) => (
          <VerdictBar
            key={`${item.fill}-${item.text}`}
            fill={item.fill}
            machine={item.machine}
            aside={item.aside}
          >
            {item.text}
          </VerdictBar>
        ))}
        <p className="t-meta">This bar sweeps its fill in when the verdict changes.</p>
        <VerdictBar fill={live.fill} machine={live.machine} aside={live.aside}>
          {live.text}
        </VerdictBar>
        <Row>
          <TextButton
            onClick={() => {
              setFillIndex(fillIndex + 1);
            }}
          >
            Change verdict
          </TextButton>
        </Row>
      </Section>

      <Section title="Machine panel">
        <MachinePanel caption="pnpm lint" badge="exit 1" tone="hold" pre>
          {REPORT}
        </MachinePanel>
        <MachinePanel caption="src/retry.ts" badge="+2 -1" pre>
          {DIFF}
        </MachinePanel>
        <MachinePanel caption="test -f ok.txt" badge="exit 0" tone="go" pre>
          {"$ test -f ok.txt\n"}
        </MachinePanel>
      </Section>

      <Section title="Key and value">
        <div style={{ maxWidth: "18rem" }}>
          <Kv
            items={[
              { key: "project", value: "aletha" },
              { key: "branch", value: "fctry/b-14-retry-on-timeout", machine: true },
              { key: "agent", value: "claude" },
              { key: "started", value: "2 h ago" },
              { key: "PR", value: "none" },
            ]}
          />
        </div>
      </Section>

      <Section title="Buttons">
        <Row>
          <Button>Start build</Button>
          <Button disabled>Start build</Button>
          <TextButton>Pause task</TextButton>
          <TextButton>Send back to build</TextButton>
          <TextButton disabled>Override and advance</TextButton>
        </Row>
      </Section>

      <Section title="Attention rows">
        <AttentionList label="Needs you">
          <AttentionRow
            id="B-14"
            project="aletha"
            title="Retry on timeout"
            reason="Review still requests changes after 2 fix rounds"
            action={
              <a href="#attention" className={textButtonClassName}>
                Open
              </a>
            }
          />
          <AttentionRow
            id="F-3"
            title="Plugin approval flow"
            reason="Spec is ready for your approval"
            action={
              <a href="#attention" className={textButtonClassName}>
                Open
              </a>
            }
          />
          <AttentionRow
            id="B-9"
            project="fctry"
            title={<a href="#attention">Lamp colours on the machine panel</a>}
            reason="Paused 2 h ago: the lamp board is done, the strip variant is next"
            action={<TextButton>Continue task</TextButton>}
          />
        </AttentionList>
      </Section>

      <Section title="Stage line">
        <StageLine stages={BUILD_STAGES} current={BUILD_STAGES[stage]?.id ?? "ready"} />
        <Row>
          <TextButton
            onClick={() => {
              setStage((stage + 1) % BUILD_STAGES.length);
            }}
          >
            Next stage
          </TextButton>
        </Row>
        <StageLine stages={BUILD_STAGES} current="ready" />
        <StageLine stages={BUILD_STAGES} current="merged" />
      </Section>

      <Section title="Tabs">
        <Tabs
          label="Task"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: "ticket", label: "Ticket" },
            { id: "spec", label: "Spec" },
            { id: "changes", label: "Changes" },
            { id: "gates", label: "Gates" },
            { id: "proofs", label: "Proofs" },
            { id: "review", label: "Review" },
            { id: "activity", label: "Activity" },
          ]}
        >
          <p className="t-body">Content of the {tab} tab. Use the arrow keys, Home and End.</p>
        </Tabs>
      </Section>

      <Section title="Table">
        <Table
          caption="Red rate per gate check"
          rows={ROWS}
          rowKey={(row) => row.check}
          columns={[
            { key: "check", header: "Check", cell: (row) => row.check, machine: true },
            { key: "runs", header: "Runs", cell: (row) => row.runs, align: "end" },
            {
              key: "rate",
              header: "Red rate",
              align: "end",
              cell: (row) =>
                row.red === null ? (
                  <span title="not measured" />
                ) : (
                  `${String(Math.round(row.red * 100))}%`
                ),
            },
            {
              key: "bar",
              header: <span className="visually-hidden">Bar</span>,
              width: "60px",
              cell: (row) =>
                row.red === null ? null : (
                  <RateBar value={row.red} label={`${String(Math.round(row.red * 100))}% red`} />
                ),
            },
          ]}
        />
        <Table
          caption="Empty"
          rows={[] as Row[]}
          rowKey={(row) => row.check}
          columns={[{ key: "check", header: "Check", cell: (row) => row.check }]}
          empty="No gate has run. The gate starts when the task moves to Validating."
        />
      </Section>

      <Section title="Checkboxes and radios">
        <Row>
          {[
            { label: "Post", checked: false, disabled: false },
            { label: "Post, checked", checked: true, disabled: false },
            { label: "Disabled", checked: false, disabled: true },
            { label: "Disabled, checked", checked: true, disabled: true },
          ].map((item) => (
            <label
              key={item.label}
              className="t-card"
              style={{ display: "inline-flex", gap: "0.5rem", alignItems: "center" }}
            >
              <input type="checkbox" defaultChecked={item.checked} disabled={item.disabled} />
              {item.label}
            </label>
          ))}
        </Row>
        <Row>
          {[
            { label: "7 days", checked: false, disabled: false },
            { label: "30 days", checked: true, disabled: false },
            { label: "Disabled", checked: false, disabled: true },
          ].map((item) => (
            <label
              key={item.label}
              className="t-card"
              style={{ display: "inline-flex", gap: "0.5rem", alignItems: "center" }}
            >
              <input
                type="radio"
                name="period"
                defaultChecked={item.checked}
                disabled={item.disabled}
              />
              {item.label}
            </label>
          ))}
          <label
            className="t-card"
            style={{ display: "inline-flex", gap: "0.5rem", alignItems: "center" }}
          >
            <input type="radio" name="locked" defaultChecked disabled />
            Disabled, checked
          </label>
        </Row>
      </Section>

      <Section title="Fields">
        <div style={{ display: "grid", gap: "1.25rem", maxWidth: "32rem" }}>
          <Field label="Path" hint="The repository directory.">
            {(control) => <Input {...control} machine defaultValue="/Users/me/Develop/aletha" />}
          </Field>
          <Field label="Name" error="Name must not be empty. Enter a project name.">
            {(control) => <Input {...control} defaultValue="" />}
          </Field>
          <Field label="Harness">
            {(control) => (
              <Select {...control} defaultValue="claude">
                <option value="claude">claude</option>
                <option value="codex">codex</option>
              </Select>
            )}
          </Field>
          <Field label="Note" hint="Saved with the resolution.">
            {(control) => <Textarea {...control} />}
          </Field>
        </div>
      </Section>

      <Section title="Markdown">
        <Markdown source={MARKDOWN} />
      </Section>

      <Section title="Cards">
        <Grid>
          <Card id="B-12" title={<a href="#cards">Retry on timeout</a>}>
            <span>3 proof criteria</span>
          </Card>
          <Card
            id="B-14"
            project="aletha"
            title="A long title that wraps onto a second line and is clamped after two lines of text"
          >
            <span>+120 −14 in 6 files</span>
            <span>Fix round 1 of 2</span>
          </Card>
          <Card id="B-15" title="Validate lamp colours">
            <LampBoard variant="strip" checks={RED_CHECKS} green={false} />
            <span>2 of 3 proofs</span>
            <span className="mono">dependabot:audit</span>
          </Card>
          <Card id="B-16" title="Escalated task" attention>
            <span>Review round 3 of 3</span>
          </Card>
          <Card
            id="B-17"
            title="Paused task"
            footer={
              <>
                <span>Paused 2 h</span>
                <TextButton>Resume agent</TextButton>
              </>
            }
          >
            <span>The lamp board is done; the strip variant and its tests are next.</span>
          </Card>
          <Card id="B-18" title="Blocked agent" footer="Blocked">
            <span>Agent is waiting for input</span>
          </Card>
        </Grid>
      </Section>

      <Section title="Sidebar with counts">
        <div
          style={{
            height: "40rem",
            display: "flex",
            transform: "translateZ(0)",
            overflow: "hidden",
            maxWidth: "13rem",
          }}
        >
          <Sidebar
            projects={[
              { id: "aletha", name: "aletha" },
              { id: "fctry", name: "fctry" },
            ]}
            project={project}
            onProjectChange={setProject}
            counts={{ review: 1, refine: 1, build: 2 }}
            pluginViews={[{ href: "/views/dependabot/advisories", title: "Advisories" }]}
            update="0.3.0"
          />
        </div>
      </Section>
    </div>
  );
}
