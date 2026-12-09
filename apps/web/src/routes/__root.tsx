import { HeadContent, Outlet, Scripts, createRootRoute } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { Shell, Sidebar, THEME_HEAD_SCRIPT } from "../shell/index.ts";
import appCss from "../styles/app.css?url";

// With `defaultSsr: false` only the shell document renders on the server; routes, including the
// root component with the navigation, render in the browser.
export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "fctry" },
    ],
    links: [
      {
        rel: "preload",
        href: "/fonts/archivo-latin.woff2",
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
      },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
});

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    // The head script sets `data-theme` before hydration.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_HEAD_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootLayout() {
  const [project, setProject] = useState<string | null>(null);
  return (
    <Shell sidebar={<Sidebar projects={[]} project={project} onProjectChange={setProject} />}>
      <Outlet />
    </Shell>
  );
}
