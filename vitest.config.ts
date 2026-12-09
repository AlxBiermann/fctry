import viteReact from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

// Tests that start git, node or a daemon need more than vitest's default 5 s.
const SPAWNING_TESTS_MS = 60_000;

// `@fctry/core` tests are pure (zod and vitest only), so they share their workers.
const PURE_TEST_FILES = "packages/core/src/**/*.test.ts";

export default defineConfig({
  test: {
    passWithNoTests: true,
    testTimeout: SPAWNING_TESTS_MS,
    hookTimeout: SPAWNING_TESTS_MS,
    projects: [
      { extends: true, test: { name: "pure", include: [PURE_TEST_FILES], isolate: false } },
      {
        extends: true,
        test: {
          name: "node",
          include: [
            "packages/*/src/**/*.test.ts",
            "plugins/**/*.test.ts",
            "tools/**/*.test.{ts,mjs}",
            "apps/web/src/**/*.test.ts",
          ],
          exclude: [...configDefaults.exclude, PURE_TEST_FILES],
        },
      },
      {
        extends: true,
        plugins: [viteReact()],
        test: {
          name: "web",
          include: ["apps/web/src/**/*.test.tsx"],
          environment: "happy-dom",
        },
      },
    ],
  },
});
