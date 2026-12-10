import { useRouter, useRouterState } from "@tanstack/react-router";
import type { MouseEvent, ReactNode } from "react";

export interface NavLinkProps {
  href: string;
  className?: string | undefined;
  /** Tooltip, for a link that shows only its icon. */
  title?: string | undefined;
  children: ReactNode;
  /** Called after a client-side navigation, e.g. to close the mobile menu. */
  onNavigate?: () => void;
  /** Set `aria-current="page"` when the link is the current section; off for the home mark. */
  markCurrent?: boolean;
}

/** True when `pathname` is the path of `href` or lies below it (`/build/B-14` is under `/build`). */
export function isCurrentPath(pathname: string, href: string): boolean {
  const path = href.split(/[?#]/, 1)[0] ?? href;
  if (path === "/") return pathname === "/";
  return pathname === path || pathname.startsWith(`${path}/`);
}

/**
 * A sidebar link that navigates inside the app. It takes a plain path because plugin views and the
 * area routes are addressed by string; `aria-current="page"` marks the current section.
 */
export function NavLink({
  href,
  className,
  title,
  children,
  onNavigate,
  markCurrent = true,
}: NavLinkProps) {
  const router = useRouter();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const current = markCurrent && isCurrentPath(pathname, href);

  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void router.navigate({ href });
    onNavigate?.();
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
