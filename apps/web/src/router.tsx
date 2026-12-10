import { createRouter } from "@tanstack/react-router";
import { NotFound } from "./lib/NotFound.tsx";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  // The default renders where the missing page would be: in the root's outlet, inside the shell.
  return createRouter({ routeTree, scrollRestoration: true, defaultNotFoundComponent: NotFound });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
