import { defineConfig } from "oxlint";

export default defineConfig({
  ignorePatterns: [
    "**/dist",
    "**/.alchemy",
    "examples/board/database/migrations",
    "docs",
    // Vendored from effect-rune.
    "crates/host/src/js/web.js",
  ],
  // Effect diagnostics run in the same checker as TypeScript via check:types.
  plugins: ["oxc", "typescript", "unicorn", "import"],
  jsPlugins: ["./scripts/lint/index.ts"],
  rules: {
    "effect-gpui/workspace-layers": "error",
    "effect-gpui/workspace-imports": "error",
    "effect-gpui/relative-imports": "error",
    "effect-gpui/statement-padding": "error",
    "import/extensions": ["error", "ignorePackages", { ts: "always", json: "always" }],
  },
});
