import {
  correctionClassSchema,
  type Area,
  type Correction,
  type CorrectionClassSummary,
  type CorrectionReport,
  type ErrorRecord,
} from "@fctry/core";
import { useId, useState, type SyntheticEvent } from "react";
import { Input, MachinePanel, Table, TextButton } from "../../components/index.ts";
import {
  ActionError,
  AdminPage,
  AdminSection,
  errorMessage,
  plainLink,
  type RenderLink,
} from "../settings/AdminLayout.tsx";
import { taskHref as taskPageHref } from "../cards/link.tsx";
import { formatMoment } from "../stats/format.ts";
import styles from "./ImprovePage.module.css";

/** The class of a correction nobody has classified yet. */
export const UNCLASSIFIED = "unclassified";
/** The reserved class of a correction that was dismissed. */
export const DISMISSED = "dismissed";

export interface ImprovePageProps {
  /** `correction.report`. */
  report: CorrectionReport;
  /** Corrections whose class is `unclassified`, newest first. */
  unclassified: readonly Correction[];
  /** Errors, open ones first. */
  errors: readonly ErrorRecord[];
  /** Sets a correction's class; `Dismiss` passes `dismissed`. A rejection shows its message. */
  onClassify: (id: string, cls: string) => void | Promise<void>;
  /** Marks an error resolved. A rejection shows its message. */
  onResolveError: (id: string) => void | Promise<void>;
  /** Link to a task page; the improve task of a class is under Maintain. */
  taskHref?: (taskId: string) => string;
  renderLink?: RenderLink;
}

/** The area of a task of a built-in process, by id prefix; improve tasks (`I`) live under Maintain. */
const PREFIX_AREAS: Readonly<Record<string, Area>> = {
  B: "build",
  R: "review",
  F: "refine",
  M: "maintain",
  I: "maintain",
};

/** A source that names a task: `task:B-14/review:2/R2-F1`. */
const TASK_SOURCE = /^task:(([A-Z]{1,3})-[1-9]\d*)(?=\/|$)/;

/**
 * The task a correction source names and the page of that task, or null when the source names no
 * task or the task's area cannot be known from its id (a plugin process prefix).
 */
export function sourceTask(source: string): { taskId: string; href: string; rest: string } | null {
  const match = TASK_SOURCE.exec(source);
  if (match === null) return null;
  const [whole, taskId = "", prefix = ""] = match;
  const area = PREFIX_AREAS[prefix];
  if (area === undefined) return null;
  return { taskId, href: taskPageHref(area, taskId), rest: source.slice(whole.length) };
}

/** Classes without an enforcer first, most frequent first. */
export function orderClasses(classes: readonly CorrectionClassSummary[]): CorrectionClassSummary[] {
  return classes
    .filter((summary) => summary.class !== UNCLASSIFIED && summary.class !== DISMISSED)
    .toSorted(
      (a, b) =>
        Number(a.rule !== null) - Number(b.rule !== null) ||
        b.occurrences - a.occurrences ||
        a.class.localeCompare(b.class),
    );
}

/** The Corrections page: correction classes and their enforcers, unclassified corrections, open errors. */
export function ImprovePage({
  report,
  unclassified,
  errors,
  onClassify,
  onResolveError,
  taskHref = (taskId) => `/maintain/${taskId}`,
  renderLink = plainLink,
}: ImprovePageProps) {
  const classes = orderClasses(report.classes);
  const suggestionsId = useId();
  const classHeadId = useId();
  const due = report.due.length;
  const open = errors.filter((error) => error.resolvedAt === null).length;

  return (
    <AdminPage
      title="Corrections"
      summary={`${String(due)} ${due === 1 ? "class needs" : "classes need"} an enforcer. ${String(unclassified.length)} unclassified ${unclassified.length === 1 ? "correction" : "corrections"}. ${String(open)} open ${open === 1 ? "error" : "errors"}.`}
    >
      <AdminSection
        title="Classes"
        note="A class seen in two tasks without an enforcer gets an improve task."
      >
        <Table
          caption="Correction classes"
          rows={classes}
          rowKey={(row) => row.class}
          empty="No correction has a class yet. Classify the corrections below."
          columns={[
            {
              key: "class",
              header: "Class",
              machine: true,
              cell: (row) => <span className={styles.nowrap}>{row.class}</span>,
            },
            {
              key: "occurrences",
              header: "Occurrences",
              align: "end",
              cell: (row) => row.occurrences,
            },
            { key: "tasks", header: "Tasks", align: "end", cell: (row) => row.tasks },
            {
              key: "rule",
              header: "Enforcer",
              cell: (row) => row.rule ?? <span className={styles.quiet}>no enforcer</span>,
            },
            {
              key: "task",
              header: "Improve task",
              machine: true,
              cell: (row) =>
                row.improveTaskId === null ? null : (
                  <span className={styles.nowrap}>
                    {renderLink(taskHref(row.improveTaskId), row.improveTaskId)}
                  </span>
                ),
            },
          ]}
        />
      </AdminSection>

      <AdminSection
        title="Unclassified"
        note={
          <>
            Give each correction a kebab-case class such as <code>missing-test</code>, or dismiss
            it.
          </>
        }
      >
        {unclassified.length === 0 ? (
          <p className={styles.empty}>Every correction has a class.</p>
        ) : (
          <>
            <datalist id={suggestionsId}>
              {classes.map((summary) => (
                <option key={summary.class} value={summary.class} />
              ))}
            </datalist>
            <div className={styles.corrections}>
              <div className={styles.head}>
                <span>Correction</span>
                <span id={classHeadId}>Class</span>
              </div>
              <ul role="list" className={styles.correctionList}>
                {unclassified.map((correction) => (
                  <UnclassifiedRow
                    key={correction.id}
                    correction={correction}
                    classHeadId={classHeadId}
                    suggestionsId={suggestionsId}
                    onClassify={onClassify}
                    renderLink={renderLink}
                  />
                ))}
              </ul>
            </div>
          </>
        )}
      </AdminSection>

      <AdminSection title="Errors" note="Failures of agents, plugins, herdr and the gate runner.">
        {errors.length === 0 ? (
          <p className={styles.empty}>No open errors.</p>
        ) : (
          <ul role="list" className={styles.list}>
            {errors.map((error) => (
              <ErrorRow key={error.id} error={error} onResolve={onResolveError} />
            ))}
          </ul>
        )}
      </AdminSection>
    </AdminPage>
  );
}

/** The problem with a typed class, or null when it can be saved. */
export function classProblem(value: string): string | null {
  if (value === "") return "Type a class first.";
  if (value === UNCLASSIFIED) return "Pick a class other than unclassified.";
  if (!correctionClassSchema.safeParse(value).success) {
    return "Use a kebab-case class such as missing-test.";
  }
  return null;
}

/** A correction's source in mono, its task id linked to the task's page when that page is known. */
function Source({ source, renderLink }: { source: string; renderLink: RenderLink }) {
  const task = sourceTask(source);
  if (task === null) return <span className="mono">{source}</span>;
  return (
    <span className="mono">
      task:{renderLink(task.href, task.taskId)}
      {task.rest}
    </span>
  );
}

function UnclassifiedRow({
  correction,
  classHeadId,
  suggestionsId,
  onClassify,
  renderLink,
}: {
  correction: Correction;
  /** The visible `Class` column heading; on narrow screens the row shows its own. */
  classHeadId: string;
  suggestionsId: string;
  onClassify: ImprovePageProps["onClassify"];
  renderLink: RenderLink;
}) {
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rowId = useId();
  const noteId = `${rowId}-note`;
  const problemId = `${rowId}-problem`;

  async function save(cls: string) {
    setBusy(true);
    setProblem(null);
    try {
      await onClassify(correction.id, cls);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const cls = value.trim();
    const found = classProblem(cls);
    if (found !== null) {
      setProblem(found);
      return;
    }
    void save(cls);
  }

  return (
    <li className={styles.correction}>
      <div className={styles.text}>
        <p className={styles.source}>
          <Source source={correction.source} renderLink={renderLink} />
          <span className="t-meta">{formatMoment(correction.date)}</span>
        </p>
        <p id={noteId} className="t-card">
          {correction.note}
        </p>
      </div>
      <form className={styles.classify} onSubmit={submit} noValidate>
        <span className={styles.rowLabel} aria-hidden="true">
          Class
        </span>
        <Input
          machine
          className={styles.classInput}
          list={suggestionsId}
          aria-labelledby={`${classHeadId} ${noteId}`}
          autoComplete="off"
          spellCheck={false}
          value={value}
          aria-invalid={problem === null ? undefined : true}
          aria-describedby={problem === null ? undefined : problemId}
          onChange={(event) => {
            setValue(event.currentTarget.value);
          }}
        />
        <TextButton type="submit" disabled={busy}>
          Classify
        </TextButton>
        <TextButton
          disabled={busy}
          onClick={() => {
            void save(DISMISSED);
          }}
        >
          Dismiss
        </TextButton>
        {problem === null ? null : (
          <div id={problemId} className={styles.problem}>
            <ActionError message={problem} />
          </div>
        )}
      </form>
    </li>
  );
}

function ErrorRow({
  error,
  onResolve,
}: {
  error: ErrorRecord;
  onResolve: ImprovePageProps["onResolveError"];
}) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const detailId = useId();
  const open = error.resolvedAt === null;

  return (
    <li className={styles.row} data-open={open ? "" : undefined}>
      <p className={styles.source}>
        <span className="mono">{error.source}</span>
        {error.taskId === null ? null : <span className="mono">{error.taskId}</span>}
        <span className="t-meta">{formatMoment(error.ts)}</span>
      </p>
      <p className="t-card">{error.message}</p>
      <div className={styles.actions}>
        {error.detail === null ? null : (
          <TextButton
            aria-expanded={expanded}
            aria-controls={detailId}
            onClick={() => {
              setExpanded(!expanded);
            }}
          >
            {expanded ? "Hide detail" : "Show detail"}
          </TextButton>
        )}
        {open ? (
          <TextButton
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setFailure(null);
              Promise.resolve(onResolve(error.id))
                .catch((reason: unknown) => {
                  setFailure(errorMessage(reason));
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          >
            Mark resolved
          </TextButton>
        ) : (
          <span className="t-meta">Resolved {formatMoment(error.resolvedAt ?? error.ts)}</span>
        )}
      </div>
      <ActionError message={failure} />
      {error.detail === null ? null : (
        <div id={detailId} hidden={!expanded}>
          <MachinePanel caption={error.source} pre>
            {error.detail}
          </MachinePanel>
        </div>
      )}
    </li>
  );
}
