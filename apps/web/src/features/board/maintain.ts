import type { BoardColumn, Card, SemverBump } from "@fctry/core";
import { counted } from "../cards/index.ts";

/** The process whose board offers `Mergeable only` and `Group by dependency`. */
export const MAINTAIN_PROCESS = "core/maintain";

/** How the updates of the Maintain board are laid out: one column per stage, or one group per dependency. */
export type BoardGrouping = "stage" | "dependency";

/** Search params of the Maintain board besides `q`: `mergeable=1` and `group=dependency`. */
export interface MaintainSearch {
  mergeable?: 1;
  group?: "dependency";
}

/** The Maintain search params of `search`; the defaults (all updates, by stage) are left out. */
export function maintainSearchOf(search: Record<string, unknown>): MaintainSearch {
  return {
    ...(search.mergeable === 1 || search.mergeable === "1" ? { mergeable: 1 } : {}),
    ...(search.group === "dependency" ? { group: "dependency" } : {}),
  };
}

const STATUS_HOLDS: Readonly<Record<Exclude<Card["status"], "active">, string>> = {
  paused: "Paused",
  needs_human: "Needs a human",
  done: "Finished",
  cancelled: "Cancelled",
};

/**
 * Why an update cannot be merged as it is, in the words of the board; null when it can. Mergeable
 * means: active in the inbox or `Mergeable`, nothing waits on an agent or the human, an open pull
 * request that its host reported mergeable, CI passing with every step passing, no merge
 * conflicts, not behind its base and no feedback to address. Anything unknown holds it back.
 */
export function mergeHold(card: Card, stageTitle: string = card.stage): string | null {
  if (card.status === "needs_human" && card.needsHumanReason !== null) {
    return card.needsHumanReason;
  }
  if (card.status !== "active") return STATUS_HOLDS[card.status];
  if (card.stage !== "inbox" && card.stage !== "ready") return `In ${stageTitle}`;
  if (card.paused !== null) return STATUS_HOLDS.paused;
  if (card.agent?.state === "blocked") return "Agent is waiting for input";
  if (card.stale) return "No agent attached";
  if (card.needsHumanReason !== null) return card.needsHumanReason;
  if (card.attention !== null && !(card.stage === "ready" && card.attention.mergePrompt)) {
    return card.attention.reason;
  }
  if (card.gate !== null && card.gate.green !== true) {
    return card.gate.green === false ? "Local gate failed" : "Local gate pending";
  }
  const { pr } = card;
  if (pr === null) return "No pull request reported";
  if (pr.state !== "open") return `Pull request ${pr.state}`;
  if (pr.conflicts) return "Merge conflicts";
  if (pr.behind > 0) return `${counted(pr.behind, "commit", "commits")} behind its base`;
  if (pr.ci !== "passing") return `Checks ${pr.ci}`;
  if (pr.checks.length === 0) return "No checks reported";
  const step = pr.checks.find((check) => check.state !== "passing");
  if (step !== undefined) return `${step.name} ${step.state}`;
  const feedback = card.openFeedback + (pr.comments ?? 0);
  if (feedback > 0) return `${counted(feedback, "comment", "comments")} to address`;
  if (pr.mergeable === false) return "Mergeability not confirmed";
  if (pr.mergeable !== true) return "Mergeability not reported";
  return null;
}

/** The update can be merged as it is: see {@link mergeHold}. */
export function isMergeable(card: Card): boolean {
  return mergeHold(card) === null;
}

/** The columns with only the mergeable updates; terminal columns end up empty. */
export function mergeableColumns(columns: readonly BoardColumn[]): readonly BoardColumn[] {
  return columns.map((column) => ({ ...column, cards: column.cards.filter(isMergeable) }));
}

const ECOSYSTEM_TITLES: Readonly<Record<string, string>> = {
  npm: "npm",
  github_actions: "GitHub Actions",
  pip: "pip",
  uv: "uv",
  bundler: "Bundler",
  cargo: "Cargo",
  composer: "Composer",
  docker: "Docker",
  gomod: "Go modules",
  gradle: "Gradle",
  maven: "Maven",
  nuget: "NuGet",
  pub: "pub",
  mix: "Hex",
  terraform: "Terraform",
};

/** An ecosystem as people name it: `github_actions` is `GitHub Actions`; unknown ones stay as they are. */
export function ecosystemTitle(ecosystem: string): string {
  return Object.hasOwn(ECOSYSTEM_TITLES, ecosystem)
    ? (ECOSYSTEM_TITLES[ecosystem] ?? ecosystem)
    : ecosystem;
}

/** Bumps from the least to the most work: `unknown` counts as the most, it is not known to be small. */
const SEMVER_ORDER: readonly SemverBump[] = ["patch", "minor", "major", "unknown"];

/** One dependency with its open updates across projects and stages. */
export interface DependencyGroup {
  /** Ecosystem and canonical package name; `?` for updates without a single dependency. */
  key: string;
  /** Null when the server did not say. */
  ecosystem: string | null;
  /** Null for the group of updates without a recorded update. */
  package: string | null;
  /** Mergeable updates first, then by project and id. */
  cards: Card[];
  mergeable: number;
  /** Distinct projects of the updates. */
  projects: number;
  /** Every target version, in the order first met. */
  targets: string[];
  /** The largest bump of the group. */
  semver: SemverBump | null;
}

const UNRECORDED = "?";

/**
 * The cards grouped by the dependency they update: ecosystem and package, across projects and
 * stages, never by project or version. Groups with the most mergeable updates come first (the
 * ones to approve and merge), then larger groups, then by package; updates without a recorded
 * update come last.
 */
export function groupByDependency(cards: readonly Card[]): DependencyGroup[] {
  const groups = new Map<string, DependencyGroup>();
  const mergeable = new Set<Card>();
  for (const card of cards) {
    // Dependabot bundles and unparsed titles have no versions. "dev group" in two
    // repositories is not a shared package, even when both use npm.
    const update = card.update?.from || card.update?.to ? card.update : null;
    const raw = update?.ecosystem?.trim().toLowerCase();
    const ecosystem = raw === "npm_and_yarn" ? "npm" : raw === "" ? null : (raw ?? null);
    const name = update?.package.trim();
    const canonical =
      ecosystem === "npm" || ecosystem === "github_actions" || ecosystem === "nuget"
        ? name?.toLowerCase()
        : ecosystem === "pip"
          ? name?.toLowerCase().replace(/[-_.]+/g, "-")
          : name;
    const key = canonical ? `${ecosystem ?? ""}\n${canonical}` : UNRECORDED;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        key,
        ecosystem,
        package: update?.package ?? null,
        cards: [],
        mergeable: 0,
        projects: 0,
        targets: [],
        semver: null,
      };
      groups.set(key, group);
    }
    group.cards.push(card);
    if (isMergeable(card)) {
      mergeable.add(card);
      group.mergeable += 1;
    }
    if (update !== null) {
      if (update.to && !group.targets.includes(update.to)) group.targets.push(update.to);
      if (
        group.semver === null ||
        SEMVER_ORDER.indexOf(update.semver) > SEMVER_ORDER.indexOf(group.semver)
      ) {
        group.semver = update.semver;
      }
    }
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.projects = new Set(group.cards.map((card) => card.projectId)).size;
    group.cards.sort(
      (a, b) =>
        Number(mergeable.has(b)) - Number(mergeable.has(a)) ||
        a.projectName.localeCompare(b.projectName) ||
        a.id.localeCompare(b.id, undefined, { numeric: true }),
    );
  }
  return result.sort(
    (a, b) =>
      Number(a.key === UNRECORDED) - Number(b.key === UNRECORDED) ||
      b.mergeable - a.mergeable ||
      b.cards.length - a.cards.length ||
      (a.package ?? "").localeCompare(b.package ?? ""),
  );
}
