import type { Board } from "@fctry/core";
import { createFileRoute, notFound, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "../../components/index.ts";
import { AreaBoard } from "../../features/board/index.ts";
import {
  BUILD_BOARD_FIXTURE,
  EMPTY_BUILD_BOARD_FIXTURE,
  IMPROVE_BOARD_FIXTURE,
  MAINTAIN_BOARD_FIXTURE,
  REFINE_BOARD_FIXTURE,
  REVIEW_BOARD_FIXTURE,
} from "../../features/board/fixtures.ts";
import { FIXTURE_NOW } from "../../features/cards/fixtures.ts";
import { NavigateProvider, type CardAction } from "../../features/cards/index.ts";
import { DASHBOARD_FIXTURE, EMPTY_DASHBOARD_FIXTURE } from "../../features/home/fixtures.ts";
import { HomeView } from "../../features/home/index.ts";
import { stressOf, stressed, type Stress } from "./-stress.ts";

const VIEWS = ["home", "build", "refine", "review", "maintain", "empty"] as const;
type View = (typeof VIEWS)[number];

const VIEW_TITLES: Readonly<Record<View, string>> = {
  home: "Home",
  build: "Build",
  refine: "Refine",
  review: "Review",
  maintain: "Maintain",
  empty: "Empty states",
};

// Development only: Home and the four area boards from fixtures, for design review.
export const Route = createFileRoute("/dev/board")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) notFound({ throw: true });
  },
  validateSearch: (search: Record<string, unknown>): { view: View; stress?: Stress } => ({
    view: VIEWS.find((view) => view === search.view) ?? "home",
    ...stressOf(search),
  }),
  component: DevBoard,
});

function describeAction(taskId: string, action: CardAction): string {
  return action.type === "plugin"
    ? `${taskId}: ${action.plugin}/${action.action}`
    : `${taskId}: ${action.type}`;
}

function DevBoard() {
  const router = useRouter();
  const { view, stress } = Route.useSearch();
  const [maintainProcess, setMaintainProcess] = useState("core/maintain");
  const [lastAction, setLastAction] = useState<string | null>(null);

  function onAction(taskId: string, action: CardAction) {
    setLastAction(describeAction(taskId, action));
  }

  const boards: Readonly<Record<Exclude<View, "home" | "empty">, Board>> = {
    build: BUILD_BOARD_FIXTURE,
    refine: REFINE_BOARD_FIXTURE,
    review: REVIEW_BOARD_FIXTURE,
    maintain: maintainProcess === "core/improve" ? IMPROVE_BOARD_FIXTURE : MAINTAIN_BOARD_FIXTURE,
  };

  return (
    // Links inside the fixtures point at real routes; in this view they only log.
    <NavigateProvider
      navigate={(href) => {
        setLastAction(`navigate ${href}`);
      }}
    >
      <div style={{ display: "grid", gap: "2rem" }}>
        <nav
          aria-label="Fixture views"
          className="t-meta"
          style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem 1.25rem" }}
        >
          {VIEWS.map((item) => (
            <a
              key={item}
              href={`/dev/board?view=${item}`}
              aria-current={item === view ? "page" : undefined}
              style={{ fontWeight: item === view ? 700 : 400 }}
              onClick={(event) => {
                event.preventDefault();
                void router.navigate({ to: "/dev/board", search: { view: item } });
              }}
            >
              {VIEW_TITLES[item]}
            </a>
          ))}
          <span aria-live="polite">{lastAction ?? ""}</span>
        </nav>

        {view === "home" ? (
          <HomeView
            dashboard={stressed(DASHBOARD_FIXTURE, stress)}
            now={FIXTURE_NOW}
            onAction={onAction}
          />
        ) : view === "empty" ? (
          <>
            <HomeView dashboard={EMPTY_DASHBOARD_FIXTURE} now={FIXTURE_NOW} />
            <AreaBoard board={EMPTY_BUILD_BOARD_FIXTURE} now={FIXTURE_NOW} />
          </>
        ) : (
          <AreaBoard
            board={stressed(boards[view], stress)}
            now={FIXTURE_NOW}
            onAction={onAction}
            onProcessChange={setMaintainProcess}
            actions={<Button>New task</Button>}
          />
        )}
      </div>
    </NavigateProvider>
  );
}
