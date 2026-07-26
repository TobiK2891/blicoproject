import { defineConfig } from "vitest/config";
import solid from "vite-plugin-solid";
import { fileURLToPath } from "node:url";

// Dedicated test config (kept separate from vite.config.ts so the production
// build stays pristine). The browser/development conditions force Solid's
// client build under jsdom — otherwise solid-js/web resolves to its server
// build and render() throws "Client-only API called on the server side".
export default defineConfig({
  plugins: [solid()],
  resolve: {
    alias: {
      "@blico/shared": fileURLToPath(new URL("../shared/src/index.ts", import.meta.url)),
    },
    conditions: ["development", "browser"],
  },
  test: {
    name: "client",
    environment: "jsdom",
    globals: true,
    // Inline Solid so Vite transforms it and the browser/development conditions
    // above take effect. Without this, Vitest externalizes solid-js and Node
    // resolves it to the server build.
    server: {
      deps: {
        inline: [/solid-js/, /@solidjs\/testing-library/, /@solidjs\/router/],
      },
    },
  },
});
