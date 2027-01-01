import type { Card, TaskAgent } from "@fctry/core";
import { createContext, use, type MouseEvent, type ReactNode } from "react";
import { withProject } from "../../lib/project.ts";

/** Include the task's project so a different sidebar filter cannot hide its run. */
export function runHref(runId: string, projectId: string): string {
  return withProject(`/agents?run=${encodeURIComponent(runId)}`, projectId);
}

/** The status panel and Working now must name the same reachable destination. */
export function cardActivityLink(card: Card, area: string) {
  const agent = card.agent;
  if (agent?.runId !== undefined) {
    return {
      href: runHref(agent.runId, card.projectId),
      destination: "Agents",
      action: runAction(agent),
    };
  }
  const href = taskHref(area, card.id);
  return card.hasActivityTab
    ? { href: `${href}?tab=activity`, destination: "Activity", action: "View activity" }
    : { href, destination: "Task", action: "Open task" };
}

export function runAction(agent: TaskAgent | Card["agent"] | undefined): string {
  // T3 command and edit approvals are visible in Agents, but only T3 Code can accept them.
  if (agent?.run?.runtime === "t3") {
    return agent.state === "blocked" && !agent.run.approval ? "Answer in Agents" : "Open in Agents";
  }
  return agent?.run?.approval ? "Answer in Agents" : "Open in Agents";
}

/** Client-side navigation to an app path; the route layer provides it, plain links work without. */
export type Navigate = (href: string) => void;

const NavigateContext = createContext<Navigate | null>(null);

/** Makes every {@link AppLink} below navigate inside the app instead of loading a page. */
export function NavigateProvider({
  navigate,
  children,
}: {
  navigate: Navigate;
  children: ReactNode;
}) {
  return <NavigateContext value={navigate}>{children}</NavigateContext>;
}

export interface AppLinkProps {
  href: string;
  className?: string | undefined;
  title?: string | undefined;
  /** Marks the link as the page shown (`aria-current="page"`). */
  current?: boolean;
  children: ReactNode;
}

/** An `<a href>` that uses the provided client-side navigation for plain left clicks. */
export function AppLink({ href, className, title, current = false, children }: AppLinkProps) {
  const navigate = use(NavigateContext);

  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (navigate === null || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  }

  return (
    <a
      href={href}
      className={className}
      title={title}
      aria-current={current ? "page" : undefined}
      onClick={onClick}
    >
      {children}
    </a>
  );
}

/** The detail page of a task: `/build/B-14`. */
export function taskHref(area: string, taskId: string): string {
  return `/${area}/${encodeURIComponent(taskId)}`;
}

/** An area board, optionally filtered to one project: `/build?project=aletha`. */
export function areaHref(area: string, projectId?: string): string {
  return projectId === undefined ? `/${area}` : `/${area}?project=${encodeURIComponent(projectId)}`;
}
