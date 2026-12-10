import type { Stats } from "@fctry/core";
import type { ReactNode } from "react";
import { Field, RateBar, Select, Table } from "../../components/index.ts";
import { AdminPage, AdminSection } from "../settings/AdminLayout.tsx";
import { formatDay, formatDecimal, formatHours, formatPercent } from "./format.ts";
import styles from "./StatsPage.module.css";

/** The periods the Stats view offers, in days. */
export const STATS_PERIODS = [7, 30, 90] as const;
export type StatsPeriod = (typeof STATS_PERIODS)[number];

export interface StatsPageProps {
  stats: Stats;
  onPeriodChange: (days: StatsPeriod) => void;
}

/** A figure whose denominator is under 5: the words `not measured` in meta text, never a zero. */
export function NotMeasured() {
  return <span className={styles.notMeasured}>not measured</span>;
}

function measured<T extends number>(value: T | null, format: (value: T) => ReactNode): ReactNode {
  return value === null ? <NotMeasured /> : format(value);
}

/** The bar beside a rate; nothing beside a figure that was not measured. */
function rateBar(value: number | null, label: string): ReactNode {
  return value === null ? null : (
    <RateBar value={value} label={`${label}: ${formatPercent(value)}`} />
  );
}

/** A process by title in body type, or by its id in mono when it has no known title. */
function processName(row: { process: string; processTitle?: string | undefined }): ReactNode {
  return row.processTitle ?? <span className="mono">{row.process}</span>;
}

type StageRow = Stats["stageTime"][number] & { firstOfProcess: boolean };

/** Stage rows grouped by process in order of first appearance, each group's first row marked. */
function groupStages(rows: Stats["stageTime"]): StageRow[] {
  const groups = Map.groupBy(rows, (row) => row.process);
  return [...groups.values()].flatMap((group) =>
    group.map((row, index) => ({ ...row, firstOfProcess: index === 0 })),
  );
}

interface Figure {
  label: string;
  value: ReactNode;
  bar: ReactNode;
}

/**
 * Stats for the project of the global switcher: tables per section, capped at a reading width,
 * rates as plain 60px bars, and a period selector.
 */
export function StatsPage({ stats, onPeriodChange }: StatsPageProps) {
  const period = `the last ${String(stats.days)} days`;
  const finished = stats.finishedPerDay.reduce((sum, day) => sum + day.count, 0);
  const busiest = Math.max(1, ...stats.finishedPerDay.map((day) => day.count));
  const days = stats.finishedPerDay.filter((day) => day.count > 0).toReversed();

  const figures: Figure[] = [
    {
      label: "First-pass review rate",
      value: measured(stats.firstPassReviewRate, formatPercent),
      bar: rateBar(stats.firstPassReviewRate, "First-pass review rate"),
    },
    {
      label: "Share of tasks that stopped",
      value: measured(stats.escalationRate, formatPercent),
      bar: rateBar(stats.escalationRate, "Share of tasks that stopped"),
    },
    {
      label: "Proof coverage",
      value: measured(stats.proofCoverage, formatPercent),
      bar: rateBar(stats.proofCoverage, "Proof coverage"),
    },
    {
      label: "Mean fix rounds of finished build tasks",
      value: measured(stats.meanFixRounds, formatDecimal),
      bar: null,
    },
    {
      label: "Pauses per finished task",
      value: measured(stats.pausesPerFinishedTask, formatDecimal),
      bar: null,
    },
    {
      label: "Median paused duration",
      value: measured(stats.medianPausedHours, formatHours),
      bar: null,
    },
  ];

  return (
    <AdminPage
      title="Stats"
      summary={`${String(finished)} ${finished === 1 ? "task" : "tasks"} finished in ${period}. A figure from fewer than 5 samples is marked not measured.`}
      actions={
        <div className={styles.selector}>
          <Field label="Period">
            {(control) => (
              <Select
                {...control}
                value={String(stats.days)}
                onChange={(event) => {
                  const days = STATS_PERIODS.find(
                    (option) => String(option) === event.currentTarget.value,
                  );
                  if (days !== undefined) onPeriodChange(days);
                }}
              >
                {STATS_PERIODS.map((days) => (
                  <option key={days} value={String(days)}>
                    Last {days} days
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      }
    >
      <AdminSection title="Review, stops and proofs">
        <div className={styles.measure}>
          <Table
            caption="Review, stop, proof and pause figures"
            rows={figures}
            rowKey={(row) => row.label}
            columns={[
              { key: "label", header: "Measure", cell: (row) => row.label },
              { key: "value", header: "Value", align: "end", cell: (row) => row.value },
              {
                key: "bar",
                header: <span className="visually-hidden">Bar</span>,
                width: "60px",
                cell: (row) => row.bar,
              },
            ]}
          />
        </div>
      </AdminSection>

      <AdminSection
        title="Finished tasks"
        note={
          days.length === 0 ? undefined : "Newest first. Days without a finished task are left out."
        }
      >
        <div className={styles.measure}>
          <Table
            caption="Tasks finished per day"
            rows={days}
            rowKey={(row) => row.date}
            empty={`No task finished in ${period}.`}
            columns={[
              { key: "date", header: "Day", cell: (row) => formatDay(row.date) },
              { key: "count", header: "Finished", align: "end", cell: (row) => row.count },
              {
                key: "bar",
                header: <span className="visually-hidden">Bar</span>,
                width: "60px",
                cell: (row) => (
                  <RateBar
                    value={row.count / busiest}
                    label={`${String(row.count)} finished on ${formatDay(row.date)}`}
                  />
                ),
              },
            ]}
          />
        </div>
      </AdminSection>

      <AdminSection title="Lead time" note="From start to finish, per process.">
        <div className={styles.measure}>
          <Table
            caption="Lead time per process"
            rows={stats.leadTime}
            rowKey={(row) => row.process}
            empty={`No task finished in ${period}.`}
            columns={[
              {
                key: "process",
                header: "Process",
                cell: (row) => processName(row),
              },
              { key: "n", header: "Finished", align: "end", cell: (row) => row.n },
              {
                key: "p50",
                header: "Median",
                align: "end",
                cell: (row) => measured(row.p50Hours, formatHours),
              },
              {
                key: "p90",
                header: "90th percentile",
                align: "end",
                cell: (row) => measured(row.p90Hours, formatHours),
              },
            ]}
          />
        </div>
      </AdminSection>

      <AdminSection title="Time per stage" note="Median time a task spent in each stage.">
        <div className={styles.measure}>
          <Table
            caption="Median time per stage"
            rows={groupStages(stats.stageTime)}
            rowKey={(row) => `${row.process} ${row.stage}`}
            empty={`No task changed stage in ${period}.`}
            columns={[
              {
                key: "process",
                header: "Process",
                // Shown once per group; the later rows keep it for assistive technology.
                cell: (row) => (
                  <span className={row.firstOfProcess ? undefined : "visually-hidden"}>
                    {processName(row)}
                  </span>
                ),
              },
              {
                key: "stage",
                header: "Stage",
                // A stage name is a label, not machine text; the id stands in for a missing title.
                cell: (row) => row.stageTitle ?? row.stage,
              },
              { key: "n", header: "Stays", align: "end", cell: (row) => row.n },
              {
                key: "median",
                header: "Median",
                align: "end",
                cell: (row) => measured(row.medianHours, formatHours),
              },
            ]}
          />
        </div>
      </AdminSection>

      <AdminSection title="Red rate per gate check" note="Runs where the check failed.">
        <div className={styles.measure}>
          <Table
            caption="Red rate per gate check"
            rows={stats.redRate}
            rowKey={(row) => row.check}
            empty={`No gate ran in ${period}.`}
            columns={[
              { key: "check", header: "Check", machine: true, cell: (row) => row.check },
              { key: "runs", header: "Runs", align: "end", cell: (row) => row.runs },
              {
                key: "rate",
                header: "Red rate",
                align: "end",
                cell: (row) => measured(row.rate, formatPercent),
              },
              {
                key: "bar",
                header: <span className="visually-hidden">Bar</span>,
                width: "60px",
                cell: (row) => rateBar(row.rate, `${row.check} red rate`),
              },
            ]}
          />
        </div>
      </AdminSection>
    </AdminPage>
  );
}
