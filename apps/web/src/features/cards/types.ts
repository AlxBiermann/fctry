import type { Card } from "@fctry/core";
import type { ComponentType, ReactNode } from "react";

/**
 * What a text button on a card or a `Needs you` row asks for. `start` is `Start build` and
 * `Start`; `plugin` is a plugin action (`Approve and merge`), which asks for confirmation first
 * when `confirm` is set.
 */
export type CardAction =
  | { type: "start" }
  | { type: "review-spec" }
  | { type: "continue" }
  | { type: "plugin"; plugin: string; action: string; confirm: boolean };

export type OnCardAction = (taskId: string, action: CardAction) => void;

export interface CardViewProps {
  card: Card;
  /** The column the card sits in. */
  stage: { id: string; title: string };
  /** The area whose board shows the card; it addresses the detail page. */
  area: string;
  /** `All projects` is selected: the project name shows right-aligned on the id line. */
  showProject: boolean;
  /** Clock for ages (`Paused 2 h ago`), as epoch milliseconds. */
  now: number;
  onAction?: OnCardAction | undefined;
  /** Launch controls (launcher menu or copy field), filled in by the launch feature. */
  launch?: ReactNode;
}

export type CardRenderer = ComponentType<CardViewProps>;
