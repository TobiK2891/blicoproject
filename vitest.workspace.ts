import { defineWorkspace } from "vitest/config";

// The client project reuses its own dedicated test config (vite-plugin-solid +
// jsdom + the browser/development resolve conditions), so Solid components are
// transformed correctly. The shared package is pure and runs in plain Node.
// Add more packages here as they gain tests.
export default defineWorkspace([
  "packages/client/vitest.config.ts",
  {
    test: {
      name: "shared",
      root: "./packages/shared",
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
  },
  {
    test: {
      name: "server",
      root: "./packages/server",
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
    resolve: {
      // The server imports `@blico/shared` by name. Point it at the source rather than a build, so a
      // test run never depends on `tsc -b` having been run first.
      alias: { "@blico/shared": new URL("./packages/shared/src/index.ts", import.meta.url).pathname },
    },
  },
]);
