import { AREAS, type Area, type Dashboard } from "@fctry/core";
import type { ReactNode } from "react";
import { Table, cx, textButtonClassName } from "../../components/index.ts";
import {
  AppLink,
  areaHref,
  counted,
  formatHours,
  percent,
  useNow,
  type OnCardAction,
} from "../cards/index.ts";
import { NeedsYouList } from "./NeedsYouList.tsx";
import styles from "./HomeView.module.css";

const AREA_TITLES: Readonly<Record<Area, string>> = {
  review: "Review",
  refine: "Refine",
  build: "Build",
  maintain: "Maintain",
};

export interface HomeViewProps {
  /** The `dashboard.get` read model. */
  dashboard: Dashboard;
  /** Clock for ages, as epoch milliseconds. */
  now?: number;
  /** `Continue task` on a paused row. */
  onAction?: OnCardAction;
  /** herdr is on: `Continue task` comes with `Copy prompt`. */
  copyPrompt?: boolean;
}

type InFlightRow = Dashboard["inFlight"][number];

function Figure({ value, label }: { value: string | null; label: string }) {
  return (
    <AppLink href="/stats" className={styles.figure}>
      {value === null ? (
        <span className={styles.value} title="not measured">
          <span className="visually-hidden">not measured</span>
        </span>
      ) : (
        <span className={styles.value}>{value}</span>
      )}
      <span className={styles.label}>{label}</span>
    </AppLink>
  );
}

function Region({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className={styles.region} aria-labelledby={id}>
      <h2 id={id} className="t-object">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Home: what needs the human first, then the work in flight, then the last days in figures. */
export function HomeView({ dashboard, now: nowProp, onAction, copyPrompt }: HomeViewProps) {
  const clock = useNow();
  const now = nowProp ?? clock;
  const showProject = dashboard.projectId === null;
  const { lastDays } = dashboard;

  return (
    <div className={styles.home}>
      <h1 className="t-view">Home</h1>

      <Region id="home-needs-you" title="Needs you">
        {dashboard.needsYou.length === 0 ? (
          <p className={styles.empty}>Nothing needs you.</p>
        ) : (
          <NeedsYouList
            rows={dashboard.needsYou}
            showProject={showProject}
            now={now}
            onAction={onAction}
            copyPrompt={copyPrompt}
          />
        )}
      </Region>

      <Region id="home-in-flight" title="In flight">
        <Table<InFlightRow>
          caption="Tasks in flight and waiting per project and area"
          rows={dashboard.inFlight}
          rowKey={(row) => row.projectId}
          empty='No project yet. Add one with "fctry project add <path>".'
          columns={[
            { key: "project", header: "Project", cell: (row) => row.projectName },
            ...AREAS.map((area) => ({
              key: area,
              header: AREA_TITLES[area],
              cell: (row: InFlightRow) => {
                const cell = row.cells[area];
                return (
                  <AppLink href={areaHref(area, row.projectId)} className={styles.cell}>
                    <span className={cell.inFlight === 0 ? styles.zero : undefined}>
                      {cell.inFlight} in flight
                    </span>
                    <span className={cx(styles.waiting, cell.waiting === 0 && styles.zero)}>
                      {cell.waiting} waiting
                    </span>
                  </AppLink>
                );
              },
            })),
          ]}
        />
      </Region>

      <Region id="home-last-days" title={`Last ${String(lastDays.days)} days`}>
        <div className={styles.figures}>
          <Figure value={String(lastDays.merged)} label="merged" />
          <Figure
            value={
              lastDays.medianLeadTimeHours === null
                ? null
                : formatHours(lastDays.medianLeadTimeHours)
            }
            label="median lead time"
          />
          <Figure
            value={
              lastDays.firstPassReviewRate === null ? null : percent(lastDays.firstPassReviewRate)
            }
            label="first-pass review"
          />
          <Figure value={String(lastDays.escalated)} label="escalated" />
        </div>
      </Region>

      {dashboard.openErrors > 0 ? (
        <Region id="home-errors" title="Open errors">
          <p className={styles.errors}>
            <span>{counted(dashboard.openErrors, "error is", "errors are")} open.</span>
            <AppLink href="/corrections" className={textButtonClassName}>
              Open Corrections
            </AppLink>
          </p>
        </Region>
      ) : null}
    </div>
  );
}
