/**
 * The workspace packages, read from the root manifest's `workspaces` and each
 * package's own `package.json`, and the graph their declared dependencies make.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, repoPath } from "./paths.ts";

/** A board app can depend on the database. The example stack assembles the apps. */
export const TIERS = ["library", "database", "app", "example"] as const;

export interface Package {
  readonly name: string;
  /** Relative to the repository root. */
  readonly dir: string;
  readonly tier: number;
  readonly declared: ReadonlySet<string>;
}

export function workspaceName(specifier: string) {
  const name = specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

  return name.startsWith("@board/") || name.startsWith("@example/") || workspace().has(name)
    ? name
    : null;
}

let packages: Map<string, Package> | undefined;

export const workspace = (): ReadonlyMap<string, Package> => (packages ??= load());

/** The workspace package `filename` belongs to, if any. */
export const packageOf = (filename: string) => {
  const path = repoPath(filename);

  if (path.startsWith("../")) return null;

  // Deepest first so examples/board/client belongs to the client, not the stack.
  for (const pkg of workspace().values())
    if (pkg.dir === "." || path === pkg.dir || path.startsWith(`${pkg.dir}/`)) return pkg;

  return null;
};

/** The declared path `from → … → to` between two packages, or `null` when there is none. */
export const pathBetween = (from: string, to: string): Array<string> | null => {
  const previous = new Map<string, string | null>([[from, null]]);
  const queue = [from];

  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    if (current === to) {
      const path: Array<string> = [];
      for (let at: string | null = to; at !== null; at = previous.get(at) ?? null) path.unshift(at);
      return path;
    }

    for (const next of workspace().get(current)?.declared ?? []) {
      if (previous.has(next) || !workspace().has(next)) continue;
      previous.set(next, current);
      queue.push(next);
    }
  }

  return null;
};

function tierOf(dir: string) {
  if (dir === ".") return TIERS.indexOf("library");
  if (dir === "examples/board/database") return TIERS.indexOf("database");
  if (dir.startsWith("examples/board/")) return TIERS.indexOf("app");
  return TIERS.indexOf("example");
}

function load() {
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    workspaces: Array<string>;
  };
  const dirs = manifest.workspaces.flatMap((pattern) => {
    if (!pattern.endsWith("/*")) return [pattern];
    const parent = pattern.slice(0, -2);

    return existsSync(join(ROOT, parent))
      ? readdirSync(join(ROOT, parent)).map((entry) => `${parent}/${entry}`)
      : [];
  });

  return new Map(
    dirs
      .filter((dir) => existsSync(join(ROOT, dir, "package.json")))
      .sort((a, b) => b.length - a.length)
      .map((dir): [string, Package] => {
        const pkg = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8")) as {
          name: string;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };

        return [
          pkg.name,
          {
            name: pkg.name,
            dir,
            tier: tierOf(dir),
            declared: new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })),
          },
        ];
      }),
  );
}
