import { watch, type FSWatcher } from "node:fs";
import { rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { BunPlugin } from "bun";

// The shell freezes Object.prototype. Effect 4.2 initializes ServiceProto by
// assigning a toString method over that inherited, non-writable property.
// Give just this target a writable own slot before Effect copies its methods.
const servicePrototype: BunPlugin = {
  name: "effect-gpui-service-prototype",
  setup(build) {
    build.onLoad({ filter: /[/\\]effect[/\\]dist[/\\]Context\.js$/ }, async ({ path }) => {
      const source = await Bun.file(path).text();

      return {
        loader: "js",
        contents: source.replace(
          /Object\.assign\(\{\s*(?=\[ServiceTypeId\]\s*:)/,
          "$&toString: undefined, ",
        ),
      };
    });
  },
};

export interface BuildOptions {
  /** Enable state restoration in a bundle run with gpui-shell --watch. */
  readonly hot?: boolean;
  /** Generate the app manifest and any assets before publishing the entry. */
  readonly prepare?: () => Promise<void>;
}

/** Bundle a TypeScript app for the standard GPUI Shell sandbox. */
export async function buildApp(entry: string, outdir: string, options: BuildOptions = {}) {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    conditions: ["production"],
    external: ["gpui", "gpui-kit", "gpui-base", "gpui-component", "gpui-fps", "gpui-shell"],
    define: { __EFFECT_GPUI_HOT__: String(options.hot === true) },
    outdir: options.hot ? undefined : outdir,
    metafile: options.hot ?? false,
    naming: "main.js",
    plugins: [servicePrototype],
  });

  await options.prepare?.();

  if (!options.hot) return result;

  for (const output of result.outputs) {
    // Shell watches the entire directory. Publish each file only once it's complete.
    const dest = join(outdir, output.path);
    const temp = dest + ".tmp";

    await Bun.write(temp, output);
    await rename(temp, dest);
  }

  return result;
}

/** Watch the local import graph, including workspace packages and atomic editor saves. */
export async function watchBuild(
  entry: string,
  outdir: string,
  options: Omit<BuildOptions, "hot"> = {},
) {
  const watchers = new Map<string, FSWatcher>();
  let inputs = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let building = false;
  let queued = false;
  let closed = false;

  async function rebuild() {
    const result = await buildApp(entry, outdir, { ...options, hot: true });

    if (closed) return;

    inputs = new Set(
      Object.keys(result.metafile!.inputs)
        .filter((name) => !name.split(/[/\\]/).includes("node_modules"))
        .map((name) => resolve(name)),
    );

    const directories = new Set(Array.from(inputs, dirname));

    for (const [dir, watcher] of watchers) {
      if (!directories.has(dir)) {
        watcher.close();
        watchers.delete(dir);
      }
    }

    for (const dir of directories) {
      if (watchers.has(dir)) continue;

      watchers.set(
        dir,
        watch(dir, (_, file) => {
          if (file && !inputs.has(resolve(dir, file))) return;
          clearTimeout(timer);
          timer = setTimeout(refresh, 60);
        }),
      );
    }

    console.log(`[effect-gpui] Built ${entry} in ${outdir}`);
  }

  async function refresh() {
    if (building) {
      queued = true;
      return;
    }

    building = true;

    do {
      queued = false;

      try {
        await rebuild();
      } catch (error) {
        console.error(error);
      }
    } while (queued && !closed);

    building = false;
  }

  function close() {
    closed = true;
    clearTimeout(timer);
    for (const watcher of watchers.values()) watcher.close();
  }

  try {
    await rebuild();
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

/** Run a single native window until the shell or the dev command exits. */
export async function watchApp(
  entry: string,
  outdir: string,
  options: Omit<BuildOptions, "hot"> = {},
) {
  const close = await watchBuild(entry, outdir, options);

  try {
    const shell = Bun.which("gpui-shell", { PATH: resolve("node_modules/.bin") }) ?? "gpui-shell";

    const child = Bun.spawn([shell, "run", resolve(outdir), "--watch"], {
      stdio: ["inherit", "inherit", "inherit"],
    });

    const stop = () => child.kill();

    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);

    try {
      process.exitCode = await child.exited;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  } finally {
    close();
  }
}
