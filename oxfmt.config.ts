import { defineConfig } from "oxfmt";

export default defineConfig({
  ignorePatterns: [
    "**/dist",
    "**/.alchemy",
    "examples/board/database/migrations",
    // Vendored from effect-rune.
    "crates/host/src/js/web.js",
    "docs/.source",
    "docs/.output",
    "docs/.tanstack",
    "docs/src/routeTree.gen.ts",
  ],
});
