import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
  retainSearchParams,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { projectIdSchema } from "@fctry/core";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { NavigateProvider } from "../features/cards/index.ts";
import { Palette } from "../features/palette/Palette.tsx";
import { PluginsProvider, useEnabledPlugins, usePluginUi } from "../features/plugin-ui/index.ts";
import { Notifier } from "../features/notify/index.ts";
import { followEvents } from "../lib/events.ts";
import { storeProject, useRememberedProject } from "../lib/project.ts";
import { pluginViewLinks } from "../lib/renderers.ts";
import { RpcError, rpcQuery } from "../lib/rpc.ts";
import { RAIL_HEAD_SCRIPT, Shell, Sidebar, THEME_HEAD_SCRIPT } from "../shell/index.ts";
import appCss from "../styles/app.css?url";

/** The project every view is filtered to; absent is `All projects`. Kept across navigations. */
export interface RootSearch {
  project?: string | undefined;
}

// With `defaultSsr: false` only the shell document renders on the server; routes, including the
// root component with the navigation, render in the browser.
export const Route = createRootRoute({
  validateSearch: (search: Record<string, unknown>): RootSearch => {
    const project = projectIdSchema.safeParse(search.project);
    return project.success ? { project: project.data } : {};
  },
  search: { middlewares: [retainSearchParams(["project"])] },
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
      { rel: "icon", type: "image/png", sizes: "32x32", href: "/favicon-32.png" },
      { rel: "icon", type: "image/png", sizes: "288x288", href: "/fctry-icon.png" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
});

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    // The head script sets `data-theme` and `data-nav` before hydration.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_HEAD_SCRIPT + RAIL_HEAD_SCRIPT }} />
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
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // The event stream refetches what changed; an answer of the daemon is final, only an
          // unreachable daemon is asked again.
          queries: {
            staleTime: 30_000,
            retry: (failures, error) =>
              failures < 2 && error instanceof RpcError && error.unreachable,
          },
        },
      }),
  );
  useEffect(() => followEvents(client), [client]);
  return (
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>
  );
}

function App() {
  const router = useRouter();
  const navigate = useNavigate();
  const { project } = Route.useSearch();
  const projects = useQuery(rpcQuery("project.list", {}));
  const dashboard = useQuery(rpcQuery("dashboard.get", project === undefined ? {} : { project }));
  const release = useQuery({ ...rpcQuery("release.status", {}), refetchInterval: 60 * 60_000 });
  const plugins = useEnabledPlugins();
  usePluginUi(plugins.plugins);
  const known = useMemo(() => projects.data?.map((entry) => entry.id), [projects.data]);
  const restore = useCallback(
    (stored: string) => {
      void navigate({ to: ".", search: (prev) => ({ ...prev, project: stored }), replace: true });
    },
    [navigate],
  );
  useRememberedProject(project, known, restore);
  const views = pluginViewLinks(plugins.plugins, project);
  return (
    <NavigateProvider
      navigate={(href) => {
        void router.navigate({ href });
      }}
    >
      <Notifier
        open={(href) => {
          void router.navigate({ href });
        }}
      />
      <PluginsProvider value={plugins}>
        <Shell
          sidebar={
            <Sidebar
              projects={projects.data ?? []}
              project={project ?? null}
              onProjectChange={(value) => {
                storeProject(value);
                void navigate({
                  to: ".",
                  search: (prev) => ({ ...prev, project: value ?? undefined }),
                });
              }}
              {...(dashboard.data === undefined ? {} : { counts: dashboard.data.areaCounts })}
              pluginViews={views}
              update={release.data?.updateAvailable === true ? release.data.latest : null}
            />
          }
        >
          <Outlet />
          <Palette
            project={project ?? null}
            projects={projects.data ?? []}
            pluginViews={views}
            navigate={(href) => {
              void router.navigate({ href });
            }}
          />
        </Shell>
      </PluginsProvider>
    </NavigateProvider>
  );
}
