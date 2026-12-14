import type { BoardColumn, Card } from "@fctry/core";
import { cardActivity, roleLine } from "../agents/runs.ts";

/** The words a card's status answers to in the filter: `active`, `paused`, `needs human` … */
function statusWords(card: Card): string {
  const words = [card.status.replace("_", " ")];
  if (card.attention !== null) words.push("needs you");
  const activity = cardActivity(card);
  if (activity) words.push(activity);
  if (card.agent?.run?.approval) words.push("blocked");
  if (card.stale) words.push("stale");
  return words.join(" ");
}

/**
 * The text a card is filtered on: id, title, the package and ecosystem of a dependency update,
 * agent label and harness, status words.
 */
function haystack(card: Card): string {
  return [
    card.id,
    card.title,
    ...(card.process === "core/maintain"
      ? [card.projectId, card.projectName, card.update?.package, card.update?.ecosystem]
      : []),
    card.agent?.label ?? "",
    card.agent?.harness ?? "",
    card.agent?.run ? roleLine(card.agent.run) : "",
    statusWords(card),
  ]
    .join("\n")
    .toLowerCase();
}

/**
 * The card matches the filter: every word of `query` occurs, ignoring case, in its id, title,
 * updated package or its ecosystem, agent or status. An empty query matches every card.
 */
export function cardMatches(card: Card, query: string): boolean {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== "");
  if (terms.length === 0) return true;
  const text = haystack(card);
  return terms.every((term) => text.includes(term));
}

/** The board's columns with only the cards that match `query`; the same array when it is empty. */
export function filterColumns(
  columns: readonly BoardColumn[],
  query: string,
): readonly BoardColumn[] {
  if (query.trim() === "") return columns;
  return columns.map((column) => ({
    ...column,
    cards: column.cards.filter((card) => cardMatches(card, query)),
  }));
}
