import { dirname, resolve } from "node:path";
import { onSpecifier } from "../imports.ts";
import { repoPath } from "../paths.ts";
import type { Rule } from "../types.ts";
import { packageOf } from "../workspace.ts";

// Board packages share the RPC contract and local connection settings.
const shared = new Set(["examples/board/rpc.ts", "examples/board/settings.ts"]);

/** A relative import stays inside its package: anything else goes through a package's exports. */
export const relativeImports: Rule = {
  create(context) {
    const owner = packageOf(context.filename);
    if (owner === null) return {};

    return onSpecifier((specifier, node) => {
      if (!specifier.startsWith(".")) return;

      const target = resolve(dirname(context.filename), specifier);

      if (packageOf(target) === owner) return;
      if (owner.dir.startsWith("examples/board/") && shared.has(repoPath(target))) return;

      // The board's integration tests exercise the client's internals.
      if (
        repoPath(context.filename).startsWith("examples/board/test/") &&
        repoPath(target).startsWith("examples/board/client/")
      )
        return;

      context.report({
        node,
        message: `${specifier} leaves ${owner.name}. Import another package by its name.`,
      });
    });
  },
};
