import { SEVERITIES, type Card, type CiState as CiStateName, type LampState } from "@fctry/core";
import type { ReactNode } from "react";
import { Lamp, LampBoard, cx } from "../../components/index.ts";
import { CardFrame } from "./CardFrame.tsx";
import { ageOf, counted, truncate } from "./format.ts";
import {
  CI_LAMP,
  MAINTAIN_PROCESS,
  isMergeable,
  prFacts,
  updateFacts,
  type MergeFact,
} from "./merge.ts";
import type { CardButton, CardViewProps } from "./types.ts";
import styles from "./templates.module.css";

/** CI state as one lamp plus its word: `checks failing`. */
export function CiState({ ci }: { ci: CiStateName }) {
  return (
    <span className={styles.lampLine}>
      <span aria-hidden="true" className={styles.lampBox}>
        <Lamp state={CI_LAMP[ci]} label="CI" green={ci === "passing"} />
      </span>
      <span>checks {ci}</span>
    </span>
  );
}

function Line({ children, quiet = false }: { children: ReactNode; quiet?: boolean }) {
  return <p className={cx(styles.line, quiet && styles.quiet)}>{children}</p>;
}

/** Quiet facts side by side; they wrap between each other, never inside one. */
function Facts({ facts }: { facts: readonly (string | null)[] }) {
  const shown = facts.filter((fact) => fact !== null);
  if (shown.length === 0) return null;
  return (
    <p className={styles.facts}>
      {shown.map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
    </p>
  );
}

/** One lamp and the fact it stands for. */
function LampFact({
  lamp,
  green = false,
  tone,
  children,
}: {
  lamp: LampState;
  green?: boolean;
  tone?: "go" | "hold";
  children: ReactNode;
}) {
  return (
    <p className={styles.lampFact}>
      <span aria-hidden="true" className={styles.lampBox}>
        <Lamp state={lamp} green={green} />
      </span>
      {tone === undefined ? (
        <span>{children}</span>
      ) : (
        <strong className={styles[tone]}>{children}</strong>
      )}
    </p>
  );
}

/** `Start agent` with its `Copy prompt`, for an active task no run works on or left behind. */
function startButtons({ card, copyPrompt }: CardViewProps): CardButton[] {
  if (card.status !== "active" || card.stale || card.agent?.runId !== undefined) return [];
  return [
    { label: "Start agent", action: { type: "start", stage: card.stage } },
    ...(copyPrompt === true
      ? [{ label: "Copy prompt", action: { type: "copy-prompt", launcher: "start" } } as const]
      : []),
  ];
}

function pluginButtons(card: Card): CardButton[] {
  return card.actions.map((action) => ({
    label: action.title,
    action: {
      type: "plugin",
      plugin: action.plugin,
      action: action.id,
      confirm: action.confirm,
    },
  }));
}

function MergeFactLine({ id, pr, fact }: { id: string; pr: Card["pr"]; fact: MergeFact }) {
  if (fact.kind === "unreported") return <Line quiet>{fact.text}</Line>;
  if (fact.kind === "problem") {
    return (
      <LampFact lamp="fail" tone="hold">
        {fact.text}
      </LampFact>
    );
  }
  if (fact.kind === "open" || pr === null) return <LampFact lamp="wait">{fact.text}</LampFact>;
  if (pr.checks.length === 0) return <LampFact lamp={CI_LAMP[pr.ci]}>{fact.text}</LampFact>;
  return (
    <div className={styles.strip}>
      <LampBoard
        variant="strip"
        checks={pr.checks.map((check) => ({ id: check.name, state: CI_LAMP[check.state] }))}
        green={false}
        label={`CI steps of ${id}`}
      />
      <span>{fact.text}</span>
    </div>
  );
}

/**
 * What stands between a pull request and its merge, one lamp per fact. An update of the Maintain
 * process that nothing holds back says `Ready to merge`. Passing checks are named only while
 * there is no fact to act on. Feedback recorded in fctry counts for Maintain alone: on a Build
 * task it sends the task back to Building instead of holding its merge.
 */
function MergeState({ card }: { card: Card }) {
  const { pr } = card;
  const maintain = card.process === MAINTAIN_PROCESS;
  if (pr === null && !maintain) return <Line quiet>No pull request yet.</Line>;
  if (maintain && isMergeable(card)) {
    return (
      <LampFact lamp="ok" green tone="go">
        Ready to merge
      </LampFact>
    );
  }
  const facts = maintain ? updateFacts(card) : pr === null ? [] : prFacts(pr, pr.comments ?? 0);
  return (
    <>
      {facts.every((fact) => fact.kind === "unreported") ? (
        <LampFact lamp="ok" green>
          Checks passing
        </LampFact>
      ) : null}
      {facts.map((fact) => (
        <MergeFactLine key={fact.text} id={card.id} pr={pr} fact={fact} />
      ))}
    </>
  );
}

/** Ready (`ready`): proof criteria, `Start agent`. */
export function ReadyCard(props: CardViewProps) {
  const { spec } = props.card;
  return (
    <CardFrame {...props} buttons={startButtons(props)}>
      {spec === null ? (
        <Line quiet>No spec yet.</Line>
      ) : (
        <Line>{counted(spec.criteria, "proof criterion", "proof criteria")}</Line>
      )}
    </CardFrame>
  );
}

/** `+120 −14 in 6 files`; a side without lines is left out, and so is an empty diff. */
function diffText(diff: Card["diff"]): string | null {
  if (diff === null || diff.files === 0) return null;
  const lines = [
    ...(diff.added > 0 ? [`+${String(diff.added)}`] : []),
    ...(diff.removed > 0 ? [`−${String(diff.removed)}`] : []),
  ];
  const files = counted(diff.files, "file", "files");
  return lines.length === 0 ? `${files} changed` : `${lines.join(" ")} in ${files}`;
}

/** Building and every agent stage (`working`): diff size, time in stage, fix round. */
export function WorkingCard(props: CardViewProps) {
  const { card, stage, now } = props;
  const diff = diffText(card.diff);
  const limit = card.fixRound <= card.maxFixRounds ? ` of ${String(card.maxFixRounds)}` : "";
  return (
    <CardFrame {...props}>
      {diff === null ? null : (
        <p className={styles.line}>
          <span className={styles.tabular}>{diff}</span>
        </p>
      )}
      <Facts
        facts={[
          // The foot of a paused card says since when nothing happens.
          card.status === "paused" ? null : `${ageOf(card.enteredStageAt, now)} in ${stage.title}`,
          card.fixRound > 0 ? `Fix round ${String(card.fixRound)}${limit}` : null,
        ]}
      />
    </CardFrame>
  );
}

/** Validating (`gates`): compact lamp strip with the failed checks named, proofs, the running check. */
export function GatesCard(props: CardViewProps) {
  const { card } = props;
  const { gate, proofs } = card;
  return (
    <CardFrame
      {...props}
      status={
        gate?.running == null ? null : (
          <>
            Running <span className="mono">{gate.running}</span>
          </>
        )
      }
    >
      {gate === null || gate.lamps.length === 0 ? (
        <Line quiet>No gate has run.</Line>
      ) : (
        <div className={styles.strip}>
          <LampBoard
            variant="strip"
            checks={gate.lamps}
            green={gate.green === true}
            label={`Gate checks of ${card.id}`}
          />
          {gate.failed.length === 0 ? null : (
            <span>
              <span className={cx("mono", styles.failed)}>{gate.failed.join(", ")}</span> failed
            </span>
          )}
        </div>
      )}
      <Facts
        facts={[
          proofs.total === 0
            ? null
            : `${String(proofs.passing)} of ${counted(proofs.total, "proof", "proofs")}`,
        ]}
      />
    </CardFrame>
  );
}

/** Reviewing and triage (`findings`): findings per severity, open findings, round. */
export function FindingsCard(props: CardViewProps) {
  const { card } = props;
  const { review } = card;
  if (review === null) {
    return (
      <CardFrame {...props}>
        <Line quiet>No review yet.</Line>
      </CardFrame>
    );
  }
  const found = SEVERITIES.filter((severity) => review.counts[severity] > 0).map(
    (severity) => `${String(review.counts[severity])} ${severity}`,
  );
  const round = `${String(review.round)} of ${String(card.maxFixRounds + 1)}`;
  const open = review.total - review.answered;
  return (
    <CardFrame {...props}>
      <Line>{found.length === 0 ? "No findings" : found.join(", ")}</Line>
      <Line quiet>
        {review.total === 0 ? `Round ${round}` : `${String(open)} open, round ${round}`}
      </Line>
    </CardFrame>
  );
}

/** PR (`pr`): what stands between the pull request and its merge, plugin actions. */
export function PrCard(props: CardViewProps) {
  return (
    <CardFrame {...props} buttons={pluginButtons(props.card)}>
      <MergeState card={props.card} />
    </CardFrame>
  );
}

/**
 * Inboxes (`ticket`): for a review task the title of the pull request, unless the card title
 * already holds it, and its author; then the ticket source and the start of its body.
 */
export function TicketCard(props: CardViewProps) {
  const { card } = props;
  const pr = card.reviewPr;
  return (
    <CardFrame {...props}>
      {pr === null ? null : (
        <>
          {card.title.includes(pr.title) ? null : <Line>{pr.title}</Line>}
          <Line quiet>by {pr.author}</Line>
        </>
      )}
      {card.ticket === null ? (
        pr === null ? (
          <Line quiet>No ticket.</Line>
        ) : null
      ) : (
        <>
          <Line quiet>
            <span className="mono">{card.ticket.source}</span>
          </Line>
          {card.ticket.body.trim() === "" ? null : <Line>{truncate(card.ticket.body, 120)}</Line>}
        </>
      )}
    </CardFrame>
  );
}

/** Refine grilling (`grill`): recorded decisions, terms and ADRs. */
export function GrillCard(props: CardViewProps) {
  const { decisions = 0, terms = 0, adrs = 0 } = props.card.decisions ?? {};
  const recorded = [
    ...(decisions > 0 ? [counted(decisions, "decision", "decisions")] : []),
    ...(terms > 0 ? [counted(terms, "term", "terms")] : []),
    ...(adrs > 0 ? [counted(adrs, "ADR", "ADRs")] : []),
  ];
  return (
    <CardFrame {...props}>
      <Line quiet={recorded.length === 0}>
        {recorded.length === 0 ? "No decision yet." : recorded.join(", ")}
      </Line>
    </CardFrame>
  );
}

/** Refine spec (`spec`): the goal, proof criteria, `Review spec`. */
export function SpecCard(props: CardViewProps) {
  const { spec } = props.card;
  return (
    <CardFrame {...props} buttons={[{ label: "Review spec", action: { type: "review-spec" } }]}>
      {spec === null ? (
        <Line quiet>No spec yet.</Line>
      ) : (
        <>
          {spec.goal === null ? null : <Line>{truncate(spec.goal, 120)}</Line>}
          <Line quiet>{counted(spec.criteria, "proof criterion", "proof criteria")}</Line>
        </>
      )}
    </CardFrame>
  );
}

/**
 * Maintain inbox (`bump`): what stands between the update and its merge. The plugin's merge comes
 * first once nothing does; until then `Start agent` is the next step.
 */
export function BumpCard(props: CardViewProps) {
  const { card } = props;
  const start = startButtons(props);
  const plugin = pluginButtons(card);
  return (
    <CardFrame
      {...props}
      buttons={isMergeable(card) ? [...plugin, ...start] : [...start, ...plugin]}
    >
      <MergeState card={card} />
    </CardFrame>
  );
}

/** A card whose template is unknown here (a plugin card before its element loads). */
export function GenericCard(props: CardViewProps) {
  return <CardFrame {...props} />;
}
