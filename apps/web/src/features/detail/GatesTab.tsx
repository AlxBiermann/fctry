import type { GateCheckState, GateRun, GateRunSummary, GateView } from "@fctry/core";
import { useState } from "react";
import {
  Lamp,
  LAMP_WORDS,
  MachinePanel,
  Table,
  TextButton,
  lampStateOf,
  textButtonClassName,
  cx,
} from "../../components/index.ts";
import { dateTime } from "./format.ts";
import styles from "./GatesTab.module.css";

export const NO_GATE_RUN = "No gate has run. The gate starts when the task moves to Validating.";

export interface GatesTabProps {
  gate: GateView | undefined;
  onSelectRun?: ((runId: string) => void) | undefined;
}

function verdictLine(green: boolean | null, failed: readonly string[]): string {
  if (green === null) return "running";
  return green ? "gate: GREEN" : `gate: RED (${failed.join(", ")})`;
}

/**
 * One quiet line about the shown run: who started it and when. The page's verdict bar already
 * names the latest verdict, so the line names one only for an earlier run picked from the table.
 */
function RunMeta({ run, earlier }: { run: GateRun; earlier: boolean }) {
  const by = run.trigger === "stage" ? "the stage" : "a command";
  if (!earlier) {
    return <p className={styles.meta}>{`Started by ${by} on ${dateTime(run.startedAt)}.`}</p>;
  }
  const failed = run.checks.filter((check) => check.status === "fail").map((check) => check.id);
  const verdict =
    run.green === null
      ? "It did not finish."
      : run.green
        ? "The gate passed."
        : `The gate failed: ${failed.join(", ")}.`;
  return (
    <p className={styles.meta}>
      {`Earlier run, started by ${by} on ${dateTime(run.startedAt)}. ${verdict}`}
    </p>
  );
}

function duration(ms: number | null): string | null {
  if (ms === null) return null;
  return ms < 1000 ? `${String(Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** One check as a lamp board row: lamp, id, state word, duration and, with output, its toggle. */
function CheckRow({ check, green }: { check: GateCheckState; green: boolean }) {
  const [open, setOpen] = useState(check.status === "fail");
  const state = lampStateOf(check.status);
  const head = (
    <>
      <Lamp state={state} label={check.id} green={green} />
      <span className={styles.id} data-s={state}>
        {check.id}
      </span>
      <span className={styles.word}>
        {LAMP_WORDS[state]}
        {check.reason === null ? null : `: ${check.reason}`}
      </span>
      <span className={styles.time}>{duration(check.durationMs)}</span>
    </>
  );
  if (check.lines.length === 0 && check.fix === null) {
    return <div className={styles.row}>{head}</div>;
  }
  return (
    <details
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
      className={styles.details}
    >
      <summary className={styles.row}>
        {head}
        <span className={cx(textButtonClassName, styles.toggle)}>
          {open ? "Hide output" : "Show output"}
        </span>
      </summary>
      <MachinePanel
        caption={check.id}
        badge={LAMP_WORDS[state]}
        {...(check.status === "fail" ? { tone: "hold" as const } : {})}
        pre
      >
        {[...check.lines, ...(check.fix === null ? [] : [`fix: ${check.fix}`])].join("\n")}
      </MachinePanel>
    </details>
  );
}

/** The selected gate run as one meta line and its lamp board of checks, then earlier runs. */
export function GatesTab({ gate, onSelectRun }: GatesTabProps) {
  if (gate === undefined) return <p className={styles.quiet}>Loading the gate.</p>;
  const run = gate.run;
  if (run === null) return <p className={styles.quiet}>{NO_GATE_RUN}</p>;
  const earlier = gate.history.filter((summary) => summary.id !== run.id);
  const latest = gate.history[0];
  return (
    <div className={styles.gates}>
      <RunMeta run={run} earlier={latest !== undefined && latest.id !== run.id} />
      <ul role="list" aria-label="Gate checks" className={styles.checks}>
        {run.checks.map((check) => (
          // A check that turns red while the run goes on remounts and opens its output.
          <li key={`${run.id}:${check.id}:${check.status}`} className={styles.check}>
            <CheckRow check={check} green={run.green === true} />
          </li>
        ))}
      </ul>
      <section aria-labelledby="gate-runs" className={styles.runs}>
        <h2 id="gate-runs" className={styles.heading}>
          Earlier runs
        </h2>
        <Table<GateRunSummary>
          caption="Earlier gate runs"
          rows={earlier}
          rowKey={(row) => row.id}
          empty="This is the first run."
          columns={[
            {
              key: "time",
              header: "Started",
              cell: (row) =>
                onSelectRun === undefined ? (
                  dateTime(row.startedAt)
                ) : (
                  <TextButton
                    onClick={() => {
                      onSelectRun(row.id);
                    }}
                  >
                    {dateTime(row.startedAt)}
                  </TextButton>
                ),
            },
            {
              key: "verdict",
              header: "Verdict",
              machine: true,
              cell: (row) => verdictLine(row.green, row.failed),
            },
            {
              key: "failed",
              header: "Failed checks",
              machine: true,
              cell: (row) => (row.failed.length === 0 ? "none" : row.failed.join(", ")),
            },
          ]}
        />
      </section>
    </div>
  );
}
