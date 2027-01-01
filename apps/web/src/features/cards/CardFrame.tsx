import { DEFAULT_PRIORITY } from "@fctry/core";
import type { ReactNode } from "react";
import { ActionMenu, Card as CardBase, TextButton } from "../../components/index.ts";
import { AgentMark } from "../agents/AgentMark.tsx";
import {
  ACTIVITY_WORDS,
  cardActivity,
  roleLine,
  roleName,
  type AgentActivity,
} from "../agents/runs.ts";
import { usePluginRuntimes } from "../plugin-ui/context.tsx";
import { ageOf, formatDuration } from "./format.ts";
import { AppLink, cardActivityLink, taskHref } from "./link.tsx";
import type { CardButton, CardViewProps } from "./types.ts";
import { updateTitle, updateVersions } from "./update.ts";
import styles from "./CardFrame.module.css";

type CardFrameProps = CardViewProps & {
  children?: ReactNode;
  /** What the foot says while neither the task nor an agent has a state to show: `Running test`. */
  status?: ReactNode;
  /** The template's actions, the likely next step first; the others go into the card's menu. */
  buttons?: readonly CardButton[];
};

/** The agent's state and its age, linking to its run or activity. */
function AgentState({
  card,
  area,
  now,
  activity,
  waiting,
}: Pick<CardViewProps, "card" | "area" | "now"> & {
  activity: AgentActivity;
  /** The agent waits for the human. */
  waiting: boolean;
}) {
  const link = cardActivityLink(card, area);
  const runtimes = usePluginRuntimes(card.projectId);
  const agent = card.agent;
  const managed = agent?.runId !== undefined;
  const since = managed ? agent.run?.since : undefined;
  const elapsed = since === undefined ? null : now - Date.parse(since);
  const name =
    agent === null || (agent.run && !managed)
      ? roleName(card.agentRole ?? "worker")
      : agent.run
        ? roleLine(agent.run, runtimes)
        : agent.label === agent.harness
          ? agent.label
          : `${agent.label}, ${agent.harness}`;
  return (
    <AppLink href={link.href} className={styles.agent} title={`${name}: ${link.action}`}>
      <AgentMark activity={activity} />
      <strong className={waiting ? styles.hold : undefined}>{ACTIVITY_WORDS[activity]}</strong>
      {elapsed === null ? null : (
        <time dateTime={since}>
          <span className="visually-hidden"> for </span>
          {elapsed < 60_000 ? "<1 min" : formatDuration(elapsed)}
        </time>
      )}{" "}
      <span className="visually-hidden">{name}</span>{" "}
      <span className="visually-hidden">
        {link.action} for {card.id}
      </span>
    </AppLink>
  );
}

/** `Continue task` or `Resume agent` of a paused or stale task. */
function resumeButtons({ card, copyPrompt }: CardViewProps): CardButton[] {
  if (card.status !== "paused" && !card.stale) return [];
  const resume = card.agentRole !== undefined || card.stale;
  return [
    {
      label: resume ? "Resume agent" : "Continue task",
      action: { type: "continue", paused: card.status === "paused", stage: card.stage },
    },
    ...(resume && copyPrompt === true
      ? [{ label: "Copy prompt", action: { type: "copy-prompt", launcher: "continue" } } as const]
      : []),
  ];
}

/** The state of the task in the foot, beside the agent's. */
function taskState({ card, now }: CardViewProps, activity: AgentActivity | null): ReactNode {
  if (card.paused !== null) return `Paused ${ageOf(card.paused.at, now)}`;
  if (card.status === "paused") return "Paused";
  if (activity === "detached") return "No agent";
  if (card.status === "needs_human") return <strong className={styles.hold}>Needs you</strong>;
  return null;
}

/**
 * The anatomy every card shares, always in this order: the id line (task id, pull request,
 * project for `All projects`), the title linking to the detail page, the template's lines, and a
 * foot with the state of the task or its agent and the next action. A title that only spells out
 * a dependency update is cut to its package, with the versions on a line of their own. A card
 * under `Needs you` gets the hold bar; its reason is not repeated on the card, the board's
 * `Needs you` list states it. A blocked card keeps the request, a paused one its handover. A
 * priority other than the default closes the lines: it explains the card's place in its column.
 */
export function CardFrame(props: CardFrameProps) {
  const { card, stage, area, showProject, now, onAction, launch, children } = props;
  const { update } = card;
  const pr = card.pr ?? card.reviewPr;
  const activity = cardActivity(card, stage.driver);
  const live = activity !== null && activity !== "detached";
  const waiting = activity === "blocked" || activity === "approval";
  const state = taskState(props, activity) ?? (live ? null : props.status) ?? null;
  const [first, ...more] = [...resumeButtons(props), ...(props.buttons ?? [])];
  const short = update === null ? null : updateTitle(card.title, update);
  const versions = update === null ? "" : updateVersions(update);
  const handover = card.paused?.summary.trim() ?? "";

  const acts = launch !== undefined || first !== undefined;
  const foot =
    live || state !== null || acts ? (
      <>
        {live ? (
          <AgentState card={card} area={area} now={now} activity={activity} waiting={waiting} />
        ) : null}
        {live && props.status != null ? <span>{props.status}</span> : null}
        {state === null ? null : <span>{state}</span>}
        {acts ? (
          <div className={styles.actions}>
            {launch}
            {first === undefined ? null : (
              <div className={styles.step}>
                <TextButton onClick={() => onAction?.(card.id, first.action)}>
                  {first.label}
                </TextButton>
                {more.length === 0 ? null : (
                  <span className={styles.menu}>
                    <ActionMenu label={`More actions for ${card.id}`} compact>
                      {more.map((button) => (
                        <button
                          type="button"
                          key={button.label}
                          onClick={() => onAction?.(card.id, button.action)}
                        >
                          {button.label}
                        </button>
                      ))}
                    </ActionMenu>
                  </span>
                )}
              </div>
            )}
          </div>
        ) : null}
      </>
    ) : undefined;

  return (
    <CardBase
      id={card.id}
      {...(pr === null
        ? {}
        : {
            reference: (
              <a className="mono" href={pr.url} target="_blank" rel="noreferrer">
                #{pr.number}
              </a>
            ),
          })}
      {...(showProject ? { project: card.projectName } : {})}
      title={
        <AppLink href={taskHref(area, card.id)} title={short === null ? undefined : card.title}>
          {short === null ? (
            card.title
          ) : (
            <>
              <span aria-hidden="true">{short}</span>
              <span className="visually-hidden">{card.title}</span>
            </>
          )}
        </AppLink>
      }
      attention={card.attention !== null}
      footer={foot}
    >
      {update === null || short !== null || card.title.includes(update.package) ? null : (
        <p className="mono">{update.package}</p>
      )}
      {versions === "" ? null : <p>{versions}</p>}
      {waiting ? (
        <p className={styles.excerpt}>
          {card.attention?.source === "blocked"
            ? card.attention.reason
            : "Agent is waiting for input"}
        </p>
      ) : null}
      {handover === "" ? null : <p className={styles.excerpt}>{handover}</p>}
      {children}
      {card.priority === DEFAULT_PRIORITY ? null : (
        <p className="t-meta">Priority {card.priority}</p>
      )}
    </CardBase>
  );
}
