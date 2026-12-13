import { defineConfig } from "oxfmt";

export default defineConfig({
  ignorePatterns: ["**/dist", "**/.alchemy", "examples/board/database/migrations"],
});
