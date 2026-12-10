import type { Finding, ReviewView, Verdict } from "@fctry/core";
import { dateTime } from "./format.ts";
import styles from "./ReviewTab.module.css";

const VERDICT_WORDS: Readonly<Record<Verdict, string>> = {
  approve: "Approved",
  "changes-requested": "Changes requested",
};

export interface ReviewTabProps {
  review: ReviewView | undefined;
  /** Set for a `core/review` task in `triage`: each finding gets a `Post` checkbox. */
  onSelectFindings?: ((findings: { id: string; post: boolean }[]) => void) | undefined;
  /** A `core/review` task past triage: each finding says whether it was chosen to post. */
  showPosted?: boolean;
}

function FindingRow({
  finding,
  onSelect,
  showPosted,
}: {
  finding: Finding;
  onSelect: ReviewTabProps["onSelectFindings"];
  showPosted: boolean;
}) {
  return (
    <li className={styles.finding}>
      <p className={styles.where}>
        <span className={styles.severity}>{finding.severity}</span>
        <span className="mono">{finding.id}</span>
        <span className="mono">
          {finding.line === null ? finding.file : `${finding.file}:${String(finding.line)}`}
        </span>
      </p>
      <p className={styles.summary}>{finding.summary}</p>
      <div className={styles.answer}>
        {finding.resolution === null ? (
          <span className={styles.open}>open</span>
        ) : (
          <span className="mono">{finding.resolution}</span>
        )}
        {onSelect === undefined ? null : (
          <label className={styles.post}>
            <input
              type="checkbox"
              checked={finding.post === true}
              onChange={(event) => {
                onSelect([{ id: finding.id, post: event.target.checked }]);
              }}
            />
            Post
            <span className="visually-hidden"> {finding.id}</span>
          </label>
        )}
        {showPosted ? (
          <span className={styles.posted}>{finding.post === true ? "Posted" : "Not posted"}</span>
        ) : null}
      </div>
    </li>
  );
}

/** Every review round, newest first, with its findings and their resolutions. */
export function ReviewTab({ review, onSelectFindings, showPosted = false }: ReviewTabProps) {
  if (review === undefined) return <p className={styles.quiet}>Loading the review.</p>;
  if (review.rounds.length === 0) {
    return (
      <p className={styles.quiet}>
        No review yet. The review starts when the task moves to Reviewing.
      </p>
    );
  }
  return (
    <div className={styles.review}>
      {review.rounds.map((round) => (
        <section key={round.id} aria-labelledby={`round-${round.id}`} className={styles.round}>
          <div className={styles.head}>
            <h2 id={`round-${round.id}`} className={styles.title}>
              Round {round.round} of {review.maxRounds}
            </h2>
            <span className={styles.verdict}>{VERDICT_WORDS[round.verdict]}</span>
            <span className={styles.meta}>{round.reviewer}</span>
            <span className={styles.meta}>{dateTime(round.createdAt)}</span>
          </div>
          {round.findings.length === 0 ? (
            <p className={styles.quiet}>No findings.</p>
          ) : (
            <ul
              role="list"
              aria-label={`Findings of round ${String(round.round)}`}
              className={styles.findings}
            >
              {round.findings.map((finding) => (
                <FindingRow
                  key={finding.id}
                  finding={finding}
                  onSelect={onSelectFindings}
                  showPosted={showPosted}
                />
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
