import type {
  CommandOutput,
  GateView,
  ProofList,
  ReviewView,
  SpecView,
  TaskDetail,
} from "@fctry/core";
import type { ReactNode } from "react";

export type DiffFiles = CommandOutput<"diff.files">;
export type DiffFile = CommandOutput<"diff.file">;
export type DecisionList = CommandOutput<"decision.list">;

/**
 * What the tabs show beyond `task.get` (events and handovers come with the task). A key left
 * undefined has not loaded yet and its tab says so.
 */
export interface DetailTabData {
  spec?: SpecView;
  decisions?: DecisionList;
  diffFiles?: DiffFiles;
  gate?: GateView;
  proofs?: ProofList;
  review?: ReviewView;
}

/** A tab a plugin adds or replaces; `render` gets the `task.get` result. */
export interface TabRenderer {
  label: string;
  render: (task: TaskDetail) => ReactNode;
}
export type TabRenderers = Readonly<Record<string, TabRenderer>>;

/** How the page reaches files served by the daemon; the default fetches from `/api/...`. */
export interface FileAccess {
  /** URL of an artifact (`artifacts/<taskId>/<file>`) for `<img>` and `<video>`. */
  artifactUrl: (taskId: string, path: string) => string;
  /** Text of a transcript (`transcripts/<taskId>/<file>`). */
  loadTranscript: (taskId: string, path: string) => Promise<string>;
  /** The unified diff of one changed file of a task (`diff.file`). */
  loadDiff: (taskId: string, path: string, signal: AbortSignal) => Promise<DiffFile>;
  /** One side of a changed image (`GET /api/diff-blob`) as a blob typed by the path's extension. */
  loadImage: (
    taskId: string,
    path: string,
    side: "old" | "new",
    signal: AbortSignal,
  ) => Promise<Blob>;
}
