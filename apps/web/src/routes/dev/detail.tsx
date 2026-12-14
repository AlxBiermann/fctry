import { createFileRoute, notFound } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { TextButton } from "../../components/index.ts";
import {
  DETAIL_FIXTURES,
  FIXTURE_NOW,
  fixtureDiff,
  fixtureTranscript,
} from "../../features/detail/fixtures.ts";
import { DAEMON_FILES, TaskDetail, type FileAccess } from "../../features/detail/index.ts";
import { stressOf, stressed, type Stress } from "./-stress.ts";

interface DetailSearch {
  fixture?: string;
  tab?: string;
  stress?: Stress;
}

// Development only: the task detail page for one fixture per task kind and state.
export const Route = createFileRoute("/dev/detail")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) notFound({ throw: true });
  },
  validateSearch: (search: Record<string, unknown>): DetailSearch => ({
    ...(typeof search.fixture === "string" ? { fixture: search.fixture } : {}),
    ...(typeof search.tab === "string" ? { tab: search.tab } : {}),
    ...stressOf(search),
  }),
  component: DevDetail,
});

/** A screenshot of an error banner; `mark` adds a 6px square at the bottom right. */
function screenshotSvg(message: string, mark: boolean): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#f3f3f3"/><rect x="80" y="80" width="1120" height="96" fill="#ffffff"/><rect x="80" y="80" width="8" height="96" fill="#ff5a3c"/><text x="120" y="138" font-family="Helvetica, Arial" font-size="32" fill="#000">${message}</text><rect x="80" y="232" width="520" height="24" fill="#e3e3e3"/><rect x="80" y="280" width="760" height="24" fill="#e3e3e3"/><rect x="80" y="328" width="640" height="24" fill="#e3e3e3"/>${mark ? '<rect x="1100" y="700" width="6" height="6" fill="#ff5a3c"/>' : ""}</svg>`;
}

const SCREENSHOT = `data:image/svg+xml,${encodeURIComponent(
  screenshotSvg("The request failed. Request id 4be1c09a", false),
)}`;

/** How long a fixture diff takes, so the Changes tab shows its loading state as the daemon does. */
const DIFF_DELAY_MS = 120;

function DevDetail() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const [last, setLast] = useState("No action yet.");
  const { stress } = search;
  const fixture = useMemo(() => {
    const found =
      DETAIL_FIXTURES.find((entry) => entry.id === search.fixture) ?? DETAIL_FIXTURES[0];
    return found === undefined
      ? undefined
      : { ...found, task: stressed(found.task, stress), data: stressed(found.data, stress) };
  }, [search.fixture, stress]);
  const diffFiles = fixture?.data.diffFiles;
  const files = useMemo<FileAccess>(
    () => ({
      artifactUrl: (taskId, path) =>
        path.endsWith(".png") ? SCREENSHOT : DAEMON_FILES.artifactUrl(taskId, path),
      loadTranscript: (_taskId, path) => Promise.resolve(fixtureTranscript(path)),
      loadDiff: async (_taskId, path) => {
        const entry = diffFiles?.files.find((file) => file.path === path);
        if (entry === undefined) throw new Error(`${path} is not changed in this fixture.`);
        await new Promise((resolve) => setTimeout(resolve, DIFF_DELAY_MS));
        return fixtureDiff(entry);
      },
      loadImage: async (_taskId, _path, side) => {
        await new Promise((resolve) => setTimeout(resolve, DIFF_DELAY_MS));
        const svg =
          side === "old"
            ? screenshotSvg("The request failed.", false)
            : screenshotSvg("The request failed. Request id 4be1c09a", true);
        return new Blob([svg], { type: "image/svg+xml" });
      },
    }),
    [diffFiles],
  );
  if (fixture === undefined) return null;

  return (
    <div style={{ display: "grid", gap: "1.5rem" }}>
      <nav
        aria-label="Fixtures"
        style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem 1.25rem" }}
      >
        {DETAIL_FIXTURES.map((entry) => (
          <TextButton
            key={entry.id}
            aria-pressed={entry.id === fixture.id}
            onClick={() => {
              void navigate({ search: { fixture: entry.id, ...(stress ? { stress } : {}) } });
            }}
          >
            {entry.label}
          </TextButton>
        ))}
      </nav>
      <p className="t-meta" role="status">
        Development view. {last}
      </p>
      <TaskDetail
        key={fixture.id}
        task={fixture.task}
        data={fixture.data}
        tab={search.tab}
        onTabChange={(tab) => {
          void navigate({
            search: { fixture: fixture.id, tab, ...(stress ? { stress } : {}) },
            replace: true,
          });
        }}
        onAction={(action, note) => {
          setLast(`Action ${action}${note === null ? "" : ` with the note "${note}"`}.`);
        }}
        onOverride={({ stage, status, mode, note, handover }) => {
          setLast(
            `${mode === "move" ? "Move only" : "Move and continue"}: ${stage} (${status})${note === null ? "" : `, reason "${note}"`}${handover === null ? "" : `, handover "${handover}"`}.`,
          );
        }}
        onBack={() => {
          setLast("Back to the board.");
        }}
        boardHref={`/${fixture.task.area ?? "build"}`}
        onSaveSpec={(markdown, reason) => {
          setLast(
            `Saved a spec of ${String(markdown.length)} characters${reason === null ? "" : ` because ${reason}`}.`,
          );
        }}
        onSelectRun={(run) => {
          setLast(`Selected gate run ${run}.`);
        }}
        onSelectFindings={(findings) => {
          setLast(
            `Post choice: ${findings.map((entry) => `${entry.id} ${entry.post ? "posted" : "kept back"}`).join(", ")}.`,
          );
        }}
        now={FIXTURE_NOW}
        files={files}
      />
    </div>
  );
}
