import type { PluginJob } from "@fctry/core";
import { useState } from "react";
import { Table, TextButton } from "../../components/index.ts";
import { ActionError, errorMessage } from "../settings/AdminLayout.tsx";
import { formatMoment } from "../stats/format.ts";
import styles from "./PluginDetailPage.module.css";

/** Runs a job now: `plugin.run`. */
export type RunJob = (job: string) => void | Promise<void>;

/** `every 30 min`, or `on request` for a job without an interval. */
export function jobInterval(everyMinutes: number): string {
  if (everyMinutes === 0) return "on request";
  if (everyMinutes % 60 === 0) return `every ${String(everyMinutes / 60)} h`;
  return `every ${String(everyMinutes)} min`;
}

/** The scheduled jobs of a loaded plugin, with their last and next run and `Run now`. */
export function PluginJobs({ jobs, onRun }: { jobs: readonly PluginJob[]; onRun: RunJob }) {
  const [running, setRunning] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  function run(job: string) {
    setRunning(job);
    setFailure(null);
    Promise.resolve(onRun(job))
      .catch((reason: unknown) => {
        setFailure(errorMessage(reason));
      })
      .finally(() => {
        setRunning(null);
      });
  }

  return (
    <>
      <Table
        caption="Jobs with their last and next run"
        rows={jobs}
        rowKey={(row) => row.id}
        columns={[
          { key: "id", header: "Job", machine: true, cell: (row) => row.id },
          { key: "every", header: "Runs", cell: (row) => jobInterval(row.everyMinutes) },
          {
            key: "last",
            header: "Last run",
            cell: (row) =>
              row.lastRunAt === null ? (
                <span className={styles.quiet}>not run yet</span>
              ) : (
                formatMoment(row.lastRunAt)
              ),
          },
          {
            key: "error",
            header: "Last error",
            cell: (row) =>
              row.lastError === null ? (
                <span className={styles.quiet}>none</span>
              ) : (
                <span className={styles.jobError}>{row.lastError}</span>
              ),
          },
          {
            key: "next",
            header: "Next run",
            cell: (row) =>
              row.nextRunAt === null ? (
                <span className={styles.quiet}>none</span>
              ) : (
                formatMoment(row.nextRunAt)
              ),
          },
          {
            key: "run",
            header: <span className="visually-hidden">Action</span>,
            cell: (row) =>
              row.running || running === row.id ? (
                <span className={styles.quiet}>running</span>
              ) : (
                <TextButton
                  aria-label={`Run ${row.id} now`}
                  disabled={running !== null}
                  onClick={() => {
                    run(row.id);
                  }}
                >
                  Run now
                </TextButton>
              ),
          },
        ]}
      />
      <ActionError message={failure} />
    </>
  );
}
