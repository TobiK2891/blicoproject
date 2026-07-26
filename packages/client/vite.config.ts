import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [solid()],
  resolve: {
    alias: {
      "@blico/shared": fileURLToPath(new URL("../shared/src/index.ts", import.meta.url)),
    },
  },
  server: {
    // 5273, not 5173: the predecessor project (C:\Users\Tobia\Blico) owns 5173.
    // A different port means a different browser origin, so the two projects
    // cannot overwrite each other's `blico-*` localStorage keys.
    port: 5273,
    strictPort: true,
  },
  build: {
    target: "es2022",
    sourcemap: true,
  },
  worker: {
    format: "es",
  },
});
