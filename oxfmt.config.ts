import { defineConfig } from "oxfmt";

export default defineConfig({
  ignorePatterns: [
    "**/dist",
    "**/.alchemy",
    "examples/board/database/migrations",
    "docs/.source",
    "docs/.output",
    "docs/.tanstack",
    "docs/src/routeTree.gen.ts",
  ],
});
