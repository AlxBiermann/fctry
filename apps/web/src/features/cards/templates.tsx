import { SEVERITIES, type Card, type CiState, type LampState } from "@fctry/core";
import type { ReactNode } from "react";
import { Lamp, LampBoard, TextButton, cx } from "../../components/index.ts";
import { roleLine } from "../agents/runs.ts";
import { CardFrame } from "./CardFrame.tsx";
import { CopyPrompt } from "./CopyPrompt.tsx";
import { ageOf, counted, truncate } from "./format.ts";
import type { CardViewProps } from "./types.ts";
import styles from "./templates.module.css";

/** The lamp of a CI state, of the whole pull request or of one step. */
export const CI_LAMP: Readonly<Record<CiState, LampState>> = {
  passing: "ok",
  failing: "fail",
  pending: "run",
  unknown: "wait",
};

/** CI state as one lamp plus its word: `checks failing`. */
export function CiState({ ci }: { ci: CiState }) {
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

function Actions({ children }: { children: ReactNode }) {
  return <p className={styles.actions}>{children}</p>;
}

/** A card's plugin actions as text buttons. */
function PluginActions({ card, onAction }: Pick<CardViewProps, "card" | "onAction">) {
  return card.actions.map((action) => (
    <TextButton
      key={`${action.plugin}/${action.id}`}
      onClick={() =>
        onAction?.(card.id, {
          type: "plugin",
          plugin: action.plugin,
          action: action.id,
          confirm: action.confirm,
        })
      }
    >
      {action.title}
    </TextButton>
  ));
}

/**
 * What stands between a pull request and its merge: the CI lamp and word, one lamp per CI step
 * with the steps that are not passing named, merge conflicts, and how far it is behind its base.
 */
function PrHealth({ id, pr }: { id: string; pr: NonNullable<Card["pr"]> }) {
  const named = (state: CiState) =>
    pr.checks
      .filter((check) => check.state === state)
      .map((check) => check.name)
      .join(", ");
  const failing = named("failing");
  const pending = named("pending");
  return (
    <>
      <Line>
        <CiState ci={pr.ci} />
      </Line>
      {pr.checks.length === 0 ? null : (
        <LampBoard
          variant="strip"
          checks={pr.checks.map((check) => ({ id: check.name, state: CI_LAMP[check.state] }))}
          green={pr.ci === "passing"}
          label={`CI steps of ${id}`}
        />
      )}
      {failing === "" ? null : <Line>failing: {failing}</Line>}
      {pending === "" ? null : <Line quiet>pending: {pending}</Line>}
      {pr.conflicts ? (
        <Line>
          <strong className={styles.hold}>Merge conflicts</strong>
        </Line>
      ) : null}
      {pr.behind > 0 ? (
        <Line>Stale: {counted(pr.behind, "commit", "commits")} behind its base</Line>
      ) : null}
    </>
  );
}

/** Ready (`ready`): proof criteria, scope globs, `Start agent`. */
export function ReadyCard(props: CardViewProps) {
  const { card, onAction, copyPrompt } = props;
  return (
    <CardFrame {...props}>
      {card.spec === null ? (
        <Line quiet>No spec yet.</Line>
      ) : (
        <>
          <Line>{counted(card.spec.criteria, "proof criterion", "proof criteria")}</Line>
          <Line quiet>{counted(card.spec.scopeGlobs, "scope glob", "scope globs")}</Line>
        </>
      )}
      {card.status === "active" && card.agent?.runId === undefined ? (
        <Actions>
          <TextButton onClick={() => onAction?.(card.id, { type: "start", stage: card.stage })}>
            Start agent
          </TextButton>
          {copyPrompt === true ? (
            <CopyPrompt taskId={card.id} launcher="start" onAction={onAction} />
          ) : null}
        </Actions>
      ) : null}
    </CardFrame>
  );
}

/** Building and every agent stage (`working`): agent, time in stage, diff size, fix round. */
export function WorkingCard(props: CardViewProps) {
  const { card, stage, now } = props;
  return (
    <CardFrame {...props}>
      {card.agent === null ? null : (
        <Line quiet>
          {card.agent.run
            ? roleLine(card.agent.run)
            : card.agent.label === card.agent.harness
              ? card.agent.label
              : `${card.agent.label}, ${card.agent.harness}`}
        </Line>
      )}
      <Line quiet>
        {ageOf(card.enteredStageAt, now)} in {stage.title}
      </Line>
      {card.diff === null ? null : (
        <Line>
          <span className={styles.tabular}>
            +{card.diff.added} -{card.diff.removed}
          </span>{" "}
          in {counted(card.diff.files, "file", "files")}
        </Line>
      )}
      {card.fixRound > 0 ? (
        <Line>
          Fix round {card.fixRound}
          {card.fixRound <= card.maxFixRounds ? ` of ${String(card.maxFixRounds)}` : null}
        </Line>
      ) : null}
    </CardFrame>
  );
}

/** Validating (`gates`): compact lamp strip, proofs, the running check. */
export function GatesCard(props: CardViewProps) {
  const { card } = props;
  const gate = card.gate;
  return (
    <CardFrame {...props}>
      {gate === null || gate.lamps.length === 0 ? (
        <Line quiet>No gate has run.</Line>
      ) : (
        <LampBoard
          variant="strip"
          checks={gate.lamps}
          green={gate.green === true}
          label={`Gate checks of ${card.id}`}
        />
      )}
      {card.proofs.total > 0 ? (
        <Line>
          {card.proofs.passing} of {counted(card.proofs.total, "proof", "proofs")}
        </Line>
      ) : null}
      {gate?.running == null ? null : (
        <Line quiet>
          Running <span className="mono">{gate.running}</span>
        </Line>
      )}
    </CardFrame>
  );
}

/** Reviewing and triage (`findings`): round, counts per severity, answered findings. */
export function FindingsCard(props: CardViewProps) {
  const { card } = props;
  const review = card.review;
  return (
    <CardFrame {...props}>
      {review === null ? (
        <Line quiet>No review yet.</Line>
      ) : (
        <>
          <Line>
            Review round {review.round} of {card.maxFixRounds + 1}
          </Line>
          <p className={styles.severities}>
            {SEVERITIES.map((severity) => {
              const count = review.counts[severity];
              return (
                <span
                  key={severity}
                  className={count === 0 ? styles.zero : undefined}
                  data-zero={count === 0 ? "" : undefined}
                >
                  {count} {severity}
                </span>
              );
            })}
          </p>
          {review.total > 0 ? (
            <Line quiet>
              {review.answered} of {review.total} answered
            </Line>
          ) : null}
        </>
      )}
    </CardFrame>
  );
}

/** PR (`pr`): number, CI and merge state, open comments, plugin actions. */
export function PrCard(props: CardViewProps) {
  const { card, onAction } = props;
  return (
    <CardFrame {...props}>
      {card.pr === null ? (
        <Line quiet>No pull request yet.</Line>
      ) : (
        <>
          <Line>
            <a className="mono" href={card.pr.url} target="_blank" rel="noreferrer">
              #{card.pr.number}
            </a>
          </Line>
          <PrHealth id={card.id} pr={card.pr} />
        </>
      )}
      {card.pr !== null && card.pr.comments !== null && card.pr.comments > 0 ? (
        <Line>{counted(card.pr.comments, "comment", "comments")} to address</Line>
      ) : null}
      {card.actions.length > 0 ? (
        <Actions>
          <PluginActions card={card} onAction={onAction} />
        </Actions>
      ) : null}
    </CardFrame>
  );
}

/**
 * Inboxes (`ticket`): for a review task the pull request (number, its title unless the card
 * title already holds it, author); then the ticket source and the start of its body.
 */
export function TicketCard(props: CardViewProps) {
  const { card } = props;
  const pr = card.reviewPr;
  return (
    <CardFrame {...props}>
      {pr === null ? null : (
        <>
          <Line>
            <a className="mono" href={pr.url} target="_blank" rel="noreferrer">
              #{pr.number}
            </a>
            {card.title.includes(pr.title) ? null : ` ${pr.title}`}
          </Line>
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

/** Refine grilling (`grill`): recorded decisions, terms and ADRs; the agent. */
export function GrillCard(props: CardViewProps) {
  const { card } = props;
  const decisions = card.decisions ?? { decisions: 0, terms: 0, adrs: 0 };
  return (
    <CardFrame {...props}>
      <p className={styles.counts}>
        <span>{counted(decisions.decisions, "decision", "decisions")}</span>
        <span>{counted(decisions.terms, "term", "terms")}</span>
        <span>{counted(decisions.adrs, "ADR", "ADRs")}</span>
      </p>
      {card.agent === null ? null : (
        <Line quiet>{card.agent.run ? roleLine(card.agent.run) : card.agent.label}</Line>
      )}
    </CardFrame>
  );
}

/** Refine spec (`spec`): the goal, proof criteria, `Review spec`. */
export function SpecCard(props: CardViewProps) {
  const { card, onAction } = props;
  return (
    <CardFrame {...props}>
      {card.spec === null ? (
        <Line quiet>No spec yet.</Line>
      ) : (
        <>
          {card.spec.goal === null ? null : <Line>{truncate(card.spec.goal, 120)}</Line>}
          <Line quiet>{counted(card.spec.criteria, "proof criterion", "proof criteria")}</Line>
        </>
      )}
      <Actions>
        <TextButton onClick={() => onAction?.(card.id, { type: "review-spec" })}>
          Review spec
        </TextButton>
      </Actions>
    </CardFrame>
  );
}

/** Maintain inbox (`bump`): package and versions unless the title names both, semver, CI, `Start` and plugin actions. */
export function BumpCard(props: CardViewProps) {
  const { card, onAction } = props;
  const update = card.update;
  const canStart = card.status === "active" && card.agent?.runId === undefined;
  return (
    <CardFrame {...props}>
      {update === null ? null : (
        <>
          {/* The title of a bump usually names both; then the two lines would only repeat it. */}
          {card.title.includes(update.package) && card.title.includes(update.to) ? null : (
            <>
              <Line>
                <span className="mono">{update.package}</span>
              </Line>
              <Line>
                {update.from} to {update.to}
              </Line>
            </>
          )}
          <Line quiet>{update.semver}</Line>
        </>
      )}
      {card.pr === null ? (
        <Line>
          <CiState ci="unknown" />
        </Line>
      ) : (
        <PrHealth id={card.id} pr={card.pr} />
      )}
      {canStart || card.actions.length > 0 ? (
        <Actions>
          {canStart ? (
            <TextButton onClick={() => onAction?.(card.id, { type: "start", stage: card.stage })}>
              Start agent
            </TextButton>
          ) : null}
          {canStart && props.copyPrompt === true ? (
            <CopyPrompt taskId={card.id} launcher="start" onAction={onAction} />
          ) : null}
          <PluginActions card={card} onAction={onAction} />
        </Actions>
      ) : null}
    </CardFrame>
  );
}

/** A card whose template is unknown here (a plugin card before its element loads). */
export function GenericCard(props: CardViewProps) {
  return <CardFrame {...props} />;
}
