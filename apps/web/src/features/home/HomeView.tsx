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
import { NotifyHint } from "../notify/index.ts";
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

interface SetupStep {
  title: string;
  sentence: ReactNode;
  href: string;
  link: string;
  done: boolean;
}

/**
 * The first steps on an installation without a project or without a task, each with the page
 * where it is done. Only adding a project and creating a task can be seen from the dashboard.
 */
export function setupSteps(dashboard: Dashboard): SetupStep[] | null {
  const hasProject = dashboard.inFlight.length > 0;
  const hasTask =
    dashboard.needsYou.length > 0 ||
    dashboard.lastDays.merged > 0 ||
    dashboard.inFlight.some((row) =>
      AREAS.some((area) => row.cells[area].inFlight + row.cells[area].waiting > 0),
    );
  if (hasProject && hasTask) return null;
  return [
    {
      title: "Add a project",
      sentence: "Register a git repository by its absolute path.",
      href: "/projects",
      link: "Open Projects",
      done: hasProject,
    },
    {
      title: "Add a gate file",
      sentence: (
        <>
          Commit <code>.fctry/gate.json</code> with the checks every task must pass, or run{" "}
          <code>/fctry:gate</code> in your agent to write it. The project's options on the Projects
          page show an example.
        </>
      ),
      href: "/projects",
      link: "Open Projects",
      done: false,
    },
    {
      title: "Connect an agent",
      sentence: "Install the skills and add the MCP config to your agent.",
      href: "/settings",
      link: "Open Settings",
      done: false,
    },
    {
      title: "Create a task",
      sentence: "Use New task on a board, for example Build.",
      href: "/build",
      link: "Open Build",
      done: hasTask,
    },
  ];
}

function Figure({ value, label }: { value: string | null; label: string }) {
  return (
    <AppLink href="/stats" className={styles.figure}>
      {value === null ? (
        <span className={cx(styles.value, styles.notMeasured)}>not measured</span>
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
  const steps = setupSteps(dashboard);

  return (
    <div className={styles.home}>
      <h1 className="t-view">Home</h1>

      <Region id="home-needs-you" title="Needs you">
        <NotifyHint count={dashboard.needsYou.length} />
        {dashboard.needsYou.length === 0 ? (
          <p className={styles.empty}>Nothing needs you.</p>
        ) : null}
        <NeedsYouList
          rows={dashboard.needsYou}
          showProject={showProject}
          now={now}
          onAction={onAction}
          copyPrompt={copyPrompt}
        />
      </Region>

      {steps === null ? null : (
        <Region id="home-setup" title="Get started">
          <ol className={styles.steps}>
            {steps.map((step) => (
              <li key={step.title} className={styles.step} data-done={step.done ? "" : undefined}>
                <p className={styles.stepTitle}>
                  {step.title}
                  {step.done ? <span className={styles.stepDone}>Done.</span> : null}
                </p>
                <p className={styles.stepSentence}>{step.sentence}</p>
                {step.done ? null : (
                  <AppLink href={step.href} className={textButtonClassName}>
                    {step.link}
                  </AppLink>
                )}
              </li>
            ))}
          </ol>
        </Region>
      )}

      {dashboard.inFlight.length === 0 ? null : (
        <Region id="home-in-flight" title="In flight">
          <Table<InFlightRow>
            caption="Tasks in flight and waiting per project and area"
            rows={dashboard.inFlight}
            rowKey={(row) => row.projectId}
            columns={[
              {
                key: "project",
                header: "Project",
                cell: (row) => (
                  <span className={styles.project} title={row.projectName}>
                    {row.projectName}
                  </span>
                ),
              },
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
      )}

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
          <Figure value={String(lastDays.escalated)} label="stopped" />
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
