import type { BoardColumn, Card } from "@fctry/core";
import { useId, type ReactNode } from "react";
import { cx } from "../../components/index.ts";
import { counted, rendererFor, type CardRenderer, type OnCardAction } from "../cards/index.ts";
import { ecosystemTitle, mergeHold, type DependencyGroup } from "./maintain.ts";
import styles from "./DependencyGroups.module.css";

type Stage = BoardColumn["stage"];

export interface DependencyGroupsProps {
  groups: readonly DependencyGroup[];
  /** The stages of the board, for each card's template and stage title. */
  stages: readonly Stage[];
  /** What the view says when no group is left. */
  empty: string;
  area: string;
  showProject: boolean;
  now: number;
  renderers?: Readonly<Record<string, CardRenderer>> | undefined;
  onAction?: OnCardAction | undefined;
  copyPrompt?: boolean | undefined;
  launch?: ((card: Card) => ReactNode) | undefined;
}

/** The facts of a group: ecosystem, target versions, the largest bump, projects, mergeable count. */
function GroupFacts({ group, showProject }: { group: DependencyGroup; showProject: boolean }) {
  const total = group.cards.length;
  return (
    <p className={styles.facts}>
      {group.package === null ? null : (
        <span>
          {group.ecosystem === null ? "Ecosystem unknown" : ecosystemTitle(group.ecosystem)}
        </span>
      )}
      {group.targets.length === 0 ? null : <span>to {group.targets.join(", ")}</span>}
      {group.semver === null || group.semver === "unknown" || total === 1 ? null : (
        <span>Largest change: {group.semver}</span>
      )}
      {showProject ? <span>{counted(group.projects, "project", "projects")}</span> : null}
      <span className={cx(group.mergeable > 0 && styles.go)}>
        {group.mergeable} of {total} ready to merge
      </span>
    </p>
  );
}

/**
 * The Maintain board grouped by dependency: one section per ecosystem and package with its open
 * updates across projects and stages. Each update keeps its card (project, pull request health,
 * actions, link to the task) under a caption with its stage, versions and bump, and whether it
 * is ready to merge or what holds it back.
 */
export function DependencyGroups({
  groups,
  stages,
  empty,
  area,
  showProject,
  now,
  renderers,
  onAction,
  copyPrompt,
  launch,
}: DependencyGroupsProps) {
  const id = useId();
  const stageOf = (card: Card): Stage =>
    stages.find((stage) => stage.id === card.stage) ?? {
      id: card.stage,
      title: card.stage,
      card: card.card,
      driver: null,
      terminal: false,
    };

  if (groups.length === 0) return <p className={styles.empty}>{empty}</p>;

  return (
    <ul role="list" className={styles.groups} aria-label="Updates by dependency">
      {groups.map((group, index) => {
        const headingId = `${id}-${String(index)}`;
        return (
          <li key={group.key}>
            <section className={styles.group} aria-labelledby={headingId}>
              <header className={styles.head}>
                <h2 id={headingId} className={styles.title}>
                  {group.package === null ? (
                    "Other updates"
                  ) : (
                    <span className={styles.package}>{group.package}</span>
                  )}
                  <span className="visually-hidden">
                    {` ${counted(group.cards.length, "update", "updates")}`}
                  </span>
                </h2>
                <GroupFacts group={group} showProject={showProject} />
              </header>
              <ul role="list" className={styles.cards}>
                {group.cards.map((card) => {
                  const stage = stageOf(card);
                  const Renderer = rendererFor(card.card, renderers);
                  const slot = launch?.(card);
                  const hold = mergeHold(card, stage.title);
                  return (
                    <li key={card.id} className={styles.item}>
                      <p className={styles.caption}>
                        <span className={styles.stage}>{stage.title}</span>
                        {card.card !== "bump" && card.update?.from && card.update.to ? (
                          <span>
                            {card.update.from} to {card.update.to} ({card.update.semver})
                          </span>
                        ) : null}
                        {hold === `In ${stage.title}` ? null : (
                          <span className={cx(styles.verdict, hold === null && styles.go)}>
                            {hold ?? "Ready to merge"}
                          </span>
                        )}
                      </p>
                      <Renderer
                        card={card}
                        stage={stage}
                        area={area}
                        showProject={showProject}
                        now={now}
                        onAction={onAction}
                        copyPrompt={copyPrompt}
                        {...(slot === undefined || slot === null ? {} : { launch: slot })}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          </li>
        );
      })}
    </ul>
  );
}
