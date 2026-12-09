import type { GateRun, GateRunSummary, GateView } from "@fctry/core";
import {
  Lamp,
  LAMP_WORDS,
  LampBoard,
  MachinePanel,
  Table,
  TextButton,
  lampStateOf,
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

/** The run's verdict as a quiet line; the page's verdict bar stays the loudest element. */
function RunVerdict({ run }: { run: GateRun }) {
  const started = `${run.trigger === "stage" ? "Started by the stage" : "Started by command"}, ${dateTime(run.startedAt)}`;
  const running = run.checks.find((check) => check.status === "run");
  const failed = run.checks.filter((check) => check.status === "fail").map((check) => check.id);
  const line =
    run.finishedAt === null
      ? `Gate running${running === undefined ? "" : `: ${running.id}`}`
      : verdictLine(run.green, failed);
  return (
    <p className={styles.verdict} role="status">
      <Lamp
        state={run.finishedAt === null ? "run" : run.green === true ? "ok" : "fail"}
        label="gate"
        green={run.green === true}
      />
      <span className={styles.line} data-s={run.green === false ? "fail" : undefined}>
        {line}
      </span>
      <span className={styles.started}>{started}</span>
    </p>
  );
}

function duration(ms: number | null): string | null {
  if (ms === null) return null;
  return ms < 1000 ? `${String(Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function CheckRows({ run }: { run: GateRun }) {
  return (
    <ul role="list" aria-label="Check output" className={styles.checks}>
      {run.checks.map((check) => {
        const state = lampStateOf(check.status);
        const head = (
          <>
            <Lamp state={state} label={check.id} green={run.green === true} />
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
        const hasOutput = check.lines.length > 0 || check.fix !== null;
        return (
          <li key={check.id} className={styles.check}>
            {hasOutput ? (
              <details open={check.status === "fail"} className={styles.details}>
                <summary className={styles.row}>{head}</summary>
                <MachinePanel
                  caption={check.id}
                  badge={LAMP_WORDS[state]}
                  {...(check.status === "fail" ? { tone: "hold" as const } : {})}
                  pre
                >
                  {[...check.lines, ...(check.fix === null ? [] : [`fix: ${check.fix}`])].join(
                    "\n",
                  )}
                </MachinePanel>
              </details>
            ) : (
              <div className={styles.row}>{head}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The selected gate run as verdict, lamp board and expandable checks, then earlier runs. */
export function GatesTab({ gate, onSelectRun }: GatesTabProps) {
  if (gate === undefined) return <p className={styles.quiet}>Loading the gate.</p>;
  const run = gate.run;
  if (run === null) return <p className={styles.quiet}>{NO_GATE_RUN}</p>;
  const earlier = gate.history.filter((summary) => summary.id !== run.id);
  return (
    <div className={styles.gates}>
      <RunVerdict run={run} />
      <LampBoard
        checks={run.checks.map((check) => ({ id: check.id, state: lampStateOf(check.status) }))}
        green={run.green === true}
      />
      <CheckRows run={run} />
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
