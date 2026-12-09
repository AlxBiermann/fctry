import type { CardTemplate } from "@fctry/core";
import { DoneRow } from "./DoneRow.tsx";
import {
  BumpCard,
  FindingsCard,
  GatesCard,
  GenericCard,
  GrillCard,
  PrCard,
  ReadyCard,
  SpecCard,
  TicketCard,
  WorkingCard,
} from "./templates.tsx";
import type { CardRenderer } from "./types.ts";

/** The built-in card templates by id. */
export const BUILTIN_CARD_RENDERERS: Readonly<Record<CardTemplate, CardRenderer>> = {
  ready: ReadyCard,
  working: WorkingCard,
  gates: GatesCard,
  findings: FindingsCard,
  pr: PrCard,
  done: DoneRow,
  ticket: TicketCard,
  grill: GrillCard,
  spec: SpecCard,
  bump: BumpCard,
};

/**
 * Card renderers by the stage's `card` id. Plugin cards are registered here by the plugin UI
 * loader; an id without a renderer falls back to {@link GenericCard}.
 */
export const cardRenderers: Record<string, CardRenderer> = { ...BUILTIN_CARD_RENDERERS };

/** The renderer for a stage's `card` id, or the generic card. */
export function rendererFor(
  card: string,
  renderers: Readonly<Record<string, CardRenderer>> = cardRenderers,
): CardRenderer {
  return renderers[card] ?? GenericCard;
}
