import { relativeImports } from "./rules/relative-imports.ts";
import { statementPadding } from "./rules/statement-padding.ts";
import { workspaceImports } from "./rules/workspace-imports.ts";
import { workspaceLayers } from "./rules/workspace-layers.ts";

export default {
  meta: { name: "effect-gpui" },
  rules: {
    "relative-imports": relativeImports,
    "statement-padding": statementPadding,
    "workspace-imports": workspaceImports,
    "workspace-layers": workspaceLayers,
  },
};
