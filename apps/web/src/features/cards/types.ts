import type { Card, StageDriver } from "@fctry/core";
import type { ComponentType, ReactNode } from "react";

/**
 * What a text button on a card or a `Needs you` row asks for. `start` is `Start build` and
 * `Start` of a card in `stage`; `continue` is `Continue task` of a task the human saw paused or
 * not, in `stage`, so a task that changed since is not launched;
 * `copy-prompt` is `Copy prompt` beside `Start` or `Continue task`: the launcher's prompt instead
 * of a launch; `plugin` is a plugin action (`Approve and merge`), which asks for confirmation
 * first when `confirm` is set.
 */
export type CardAction =
  | { type: "start"; stage: string }
  | { type: "review-spec" }
  | { type: "continue"; paused: boolean; stage: string }
  | { type: "copy-prompt"; launcher: "start" | "continue" }
  | { type: "plugin"; plugin: string; action: string; confirm: boolean };

export type OnCardAction = (taskId: string, action: CardAction) => void;

/** A text button in the foot of a card; `label` is unique on its card. */
export interface CardButton {
  label: string;
  action: CardAction;
}

export interface CardViewProps {
  card: Card;
  /** The column the card sits in. */
  stage: { id: string; title: string; driver?: StageDriver | null };
  /** The area whose board shows the card; it addresses the detail page. */
  area: string;
  /** `All projects` is selected: the project name shows right-aligned on the id line. */
  showProject: boolean;
  /** Clock for ages (`Paused 2 h ago`), as epoch milliseconds. */
  now: number;
  onAction?: OnCardAction | undefined;
  /** herdr is on, so `Start` and `Continue task` start an agent: they come with `Copy prompt`. */
  copyPrompt?: boolean | undefined;
  /** Launch controls (launcher menu or copy field), filled in by the launch feature. */
  launch?: ReactNode;
}

export type CardRenderer = ComponentType<CardViewProps>;
