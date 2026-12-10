import { maintainInputSchema, reviewInputSchema, type TaskDetail } from "@fctry/core";
import { Kv, Markdown, type KvItem } from "../../components/index.ts";
import { FOREIGN_MARKDOWN } from "./RemoteImage.tsx";
import styles from "./TicketTab.module.css";

/** The pull request a `core/review` or `core/maintain` task works on, from its `input`. */
function inputFacts(task: TaskDetail): KvItem[] {
  const review = reviewInputSchema.safeParse(task.input);
  if (review.success) {
    const pr = review.data.pr;
    return [
      {
        key: "PR",
        value: (
          <a href={pr.url} target="_blank" rel="noreferrer">
            #{pr.number}
          </a>
        ),
        machine: true,
      },
      { key: "title", value: pr.title },
      { key: "author", value: pr.author },
      { key: "head", value: pr.headRef, machine: true },
      { key: "base", value: pr.baseRef, machine: true },
    ];
  }
  const maintain = maintainInputSchema.safeParse(task.input);
  if (maintain.success) {
    const { pr, update } = maintain.data;
    return [
      { key: "package", value: update.package, machine: true },
      { key: "update", value: `${update.from} to ${update.to}` },
      { key: "semver", value: update.semver },
      { key: "ecosystem", value: update.ecosystem },
      {
        key: "PR",
        value: (
          <a href={pr.url} target="_blank" rel="noreferrer">
            #{pr.number}
          </a>
        ),
        machine: true,
      },
      { key: "head", value: pr.headRef, machine: true },
    ];
  }
  return [];
}

/** Where the work came from: the ticket's source, title, body and labels. */
export function TicketTab({ task }: { task: TaskDetail }) {
  const ticket = task.ticket;
  const facts = inputFacts(task);
  return (
    <div className={styles.ticket}>
      {ticket === null ? (
        <p className={styles.quiet}>This task has no ticket.</p>
      ) : (
        <>
          <p className={styles.source}>
            <span className="mono">{ticket.source}</span>
            {ticket.url === undefined ? null : (
              <a href={ticket.url} target="_blank" rel="noreferrer">
                Open the ticket
              </a>
            )}
          </p>
          <h2 className={styles.title}>{ticket.title}</h2>
          {ticket.body.trim() === "" ? (
            <p className={styles.quiet}>The ticket has no body.</p>
          ) : (
            <Markdown source={ticket.body} html components={FOREIGN_MARKDOWN} />
          )}
          {ticket.labels === undefined || ticket.labels.length === 0 ? null : (
            <ul role="list" aria-label="Labels" className={styles.labels}>
              {ticket.labels.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          )}
        </>
      )}
      {facts.length === 0 ? null : (
        <div className={styles.facts}>
          <Kv items={facts} />
        </div>
      )}
    </div>
  );
}
