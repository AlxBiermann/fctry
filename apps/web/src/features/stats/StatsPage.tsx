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
  /** Projects for the selector; `stats.projectId` null is `All projects`. */
  projects: readonly { id: string; name: string }[];
  onProjectChange: (project: string | null) => void;
  onPeriodChange: (days: StatsPeriod) => void;
  /**
   * Stage titles per process ref (`core/build` to `building` to `Building`). `stats.get` names
   * stages by id only; a stage without a title here shows its id as machine text.
   */
  stageTitles?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/**
 * A figure whose denominator is under 5: an empty cell titled `not measured`, never a zero. The
 * hidden word gives assistive technology the same reading as the title.
 */
export function NotMeasured() {
  return (
    <span className={styles.notMeasured} title="not measured">
      <span className="visually-hidden">not measured</span>
    </span>
  );
}

function measured<T extends number>(value: T | null, format: (value: T) => ReactNode): ReactNode {
  return value === null ? <NotMeasured /> : format(value);
}

function rateBar(value: number | null, label: string): ReactNode {
  return value === null ? (
    <NotMeasured />
  ) : (
    <RateBar value={value} label={`${label}: ${formatPercent(value)}`} />
  );
}

interface Figure {
  label: string;
  value: ReactNode;
  bar: ReactNode;
}

const ALL_PROJECTS = "";

/** Stats: tables per section, rates as plain 60px bars, project and period selectors. */
export function StatsPage({
  stats,
  projects,
  onProjectChange,
  onPeriodChange,
  stageTitles = {},
}: StatsPageProps) {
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
      label: "Escalation rate",
      value: measured(stats.escalationRate, formatPercent),
      bar: rateBar(stats.escalationRate, "Escalation rate"),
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
      summary={`${String(finished)} ${finished === 1 ? "task" : "tasks"} finished in ${period}. A figure from fewer than 5 samples is left empty and marked not measured.`}
      actions={
        <>
          <div className={styles.selector}>
            <Field label="Project">
              {(control) => (
                <Select
                  {...control}
                  value={stats.projectId ?? ALL_PROJECTS}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    onProjectChange(value === ALL_PROJECTS ? null : value);
                  }}
                >
                  <option value={ALL_PROJECTS}>All projects</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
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
        </>
      }
    >
      <AdminSection title="Review, escalation and proofs">
        <Table
          caption="Review, escalation, proof and pause figures"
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
      </AdminSection>

      <AdminSection
        title="Finished tasks"
        note={
          days.length === 0 ? undefined : "Newest first. Days without a finished task are left out."
        }
      >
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
      </AdminSection>

      <AdminSection title="Lead time" note="From start to finish, per process.">
        <Table
          caption="Lead time per process"
          rows={stats.leadTime}
          rowKey={(row) => row.process}
          empty={`No task finished in ${period}.`}
          columns={[
            { key: "process", header: "Process", machine: true, cell: (row) => row.process },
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
      </AdminSection>

      <AdminSection title="Time per stage" note="Median time a task spent in each stage.">
        <Table
          caption="Median time per stage"
          rows={stats.stageTime}
          rowKey={(row) => `${row.process} ${row.stage}`}
          empty={`No task changed stage in ${period}.`}
          columns={[
            { key: "process", header: "Process", machine: true, cell: (row) => row.process },
            {
              key: "stage",
              header: "Stage",
              cell: (row) => stageTitles[row.process]?.[row.stage] ?? <code>{row.stage}</code>,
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
      </AdminSection>

      <AdminSection title="Red rate per gate check" note="Runs where the check failed.">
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
      </AdminSection>
    </AdminPage>
  );
}
