import { watch as watchPath, type FSWatcher } from "node:fs";
import { rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { BuildOutput, BunPlugin } from "bun";
import {
  Console,
  Effect,
  Exit,
  FileSystem,
  Logger,
  Path,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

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

/** A bundle, a hook or a GPUI Shell command failed. */
export class BuildError extends Schema.TaggedError<BuildError>()("BuildError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const attempt = <A>(message: string, evaluate: () => PromiseLike<A>) =>
  Effect.tryPromise({ try: evaluate, catch: (cause) => new BuildError({ message, cause }) });

// ---------------------------------------------------------------------------
// Compiling one entry

export interface CompileOptions<E = never, R = never> {
  /** Enable state restoration in a bundle run with gpui-shell --watch. */
  readonly hot?: boolean;
  /** Generate the app manifest and any assets before publishing the entry. */
  readonly prepare?: Effect.Effect<void, E, R>;
}

/** Bundle a TypeScript entry into `outdir/main.js` for the GPUI Shell sandbox. */
export const compile = Effect.fn("compile")(function* <E = never, R = never>(
  entry: string,
  outdir: string,
  options: CompileOptions<E, R> = {},
): Effect.fn.Return<BuildOutput, BuildError | E, R> {
  const hot = options.hot === true;

  const result = yield* attempt(`Failed to bundle ${entry}`, () =>
    Bun.build({
      entrypoints: [entry],
      target: "browser",
      format: "esm",
      conditions: ["production"],
      external: [
        "gpui",
        "gpui-kit",
        "gpui-base",
        "gpui-component",
        "gpui-fps",
        "gpui-shell",
        "effect-gpui-desktop",
      ],
      define: { __EFFECT_GPUI_HOT__: String(hot) },
      outdir: hot ? undefined : outdir,
      metafile: hot,
      naming: "main.js",
      plugins: [servicePrototype],
    }),
  );

  if (options.prepare) yield* options.prepare;

  if (!hot) return result;

  for (const output of result.outputs) {
    // Shell watches the entire directory. Publish each file only once it's complete.
    const dest = join(outdir, output.path);
    const temp = dest + ".tmp";

    yield* attempt(`Failed to write ${dest}`, async () => {
      await Bun.write(temp, output);
      await rename(temp, dest);
    });
  }

  return result;
});

/**
 * Compile with `hot: true`, then rebuild whenever a local input changes until
 * the scope closes. A failed rebuild logs its cause and keeps the last bundle.
 */
export const watchCompile = Effect.fn("watchCompile")(function* <E = never, R = never>(
  entry: string,
  outdir: string,
  options: Omit<CompileOptions<E, R>, "hot"> = {},
): Effect.fn.Return<void, BuildError | E, R | Scope.Scope> {
  const changes = yield* Queue.unbounded<void>();
  const watchers = new Map<string, FSWatcher>();
  let inputs = new Set<string>();

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    }),
  );

  const rebuild = Effect.gen(function* () {
    const result = yield* compile(entry, outdir, { ...options, hot: true });

    inputs = new Set(
      Object.keys(result.metafile?.inputs ?? {})
        .filter((name) => !name.split(/[/\\]/).includes("node_modules"))
        .map((name) => resolve(name)),
    );

    const directories = new Set(Array.from(inputs, dirname));

    for (const [dir, watcher] of watchers) {
      if (directories.has(dir)) continue;
      watcher.close();
      watchers.delete(dir);
    }

    for (const dir of directories) {
      if (watchers.has(dir)) continue;

      const watcher = watchPath(dir, (_, file) => {
        if (file && inputs.has(resolve(dir, file))) Queue.offerUnsafe(changes, undefined);
      });

      watchers.set(dir, watcher);
    }

    yield* Console.log(`[effect-gpui] Built ${entry} in ${outdir}`);
  });

  yield* rebuild;

  // Debounce editor bursts. The stream runs one rebuild at a time.
  yield* Stream.fromQueue(changes).pipe(
    Stream.debounce("60 millis"),
    Stream.runForEach(() =>
      rebuild.pipe(
        Effect.catchCause((cause) =>
          Effect.logError(cause).pipe(Effect.provideService(Logger.LogToStderr, true)),
        ),
      ),
    ),
    Effect.forkScoped,
  );
});

// ---------------------------------------------------------------------------
// Apps

/** The GPUI Shell manifest. `name`, `entry` and `shell-version` are filled in. */
export interface Manifest {
  readonly id: string;
  readonly version: string;
  readonly "shell-version"?: string;
  readonly capabilities?: unknown;
  readonly [key: string]: unknown;
}

/**
 * Desktop choices fixed before the app's script runs. Needs `effect-gpui-host`
 * as the app's `shell`. Written as `effect-gpui.json` next to `main.js`.
 */
export interface DesktopConfig {
  /** `"accessory"` hides the Dock icon, for menu bar utilities and launchers. */
  readonly activation?: "regular" | "accessory";
  readonly window?: {
    /** `"panel"` floats above other windows, on every Space, without a title bar. */
    readonly kind?: "normal" | "panel";
    readonly width?: number;
    readonly height?: number;
    /** Show the window on launch. Defaults to `true`. */
    readonly visible?: boolean;
    /** Hide the window when it loses the keyboard. */
    readonly hideOnBlur?: boolean;
    readonly background?: "opaque" | "transparent" | "blurred";
  };
}

/** A value, or a function that computes it again for every build. */
export type Dynamic<A> = A | (() => A | PromiseLike<A>);

export interface AppConfig {
  /** Display name, used for the manifest, the `.app` and the `.dmg`. */
  readonly name: string;
  /** The app entry, built into `<outdir>/app` and `<outdir>/dev`. */
  readonly entry: string;
  /** Output root. Defaults to `dist`. */
  readonly outdir?: string;
  /** Extra entries, each built into `<outdir>/<name>` and checked by `check`. */
  readonly fixtures?: Readonly<Record<string, string>>;
  /** Written as `gpui-shell.json` next to `main.js`. */
  readonly manifest?: Dynamic<Manifest>;
  /** Extra files by path relative to the output folder, such as icons. */
  readonly assets?: Dynamic<Readonly<Record<string, string | Uint8Array>>>;
  /** Override the GPUI Shell executable for this app. */
  readonly shell?: string;
  /** A square PNG used as the `.app` icon. */
  readonly icon?: string;
  /** Desktop integration. Requires `effect-gpui-host` as the `shell`. */
  readonly desktop?: DesktopConfig;
}

/** Describe an app once for `build`, `dev`, `start`, `check` and `bundle`. */
export const defineApp = <const A extends AppConfig>(app: A): A => app;

/** The GPUI Shell release the manifest asks for when it doesn't name one. */
export const shellVersion = "0.13.0";

export type Target = "app" | "dev" | (string & {});

const resolveDynamic = <A>(value: Dynamic<A>, label: string) =>
  attempt(label, async () =>
    typeof value === "function" ? await (value as () => A | PromiseLike<A>)() : value,
  );

const writeIfChanged = Effect.fnUntraced(function* (file: string, contents: string | Uint8Array) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const bytes = typeof contents === "string" ? new TextEncoder().encode(contents) : contents;

  if (yield* fs.exists(file)) {
    const current = yield* fs.readFile(file);
    if (current.length === bytes.length && current.every((byte, i) => byte === bytes[i])) return;
  }

  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFile(file, bytes);
});

const ManifestJson = Schema.fromJsonString(Schema.Unknown, { space: 2 });

const prepareApp = Effect.fnUntraced(function* (app: AppConfig, outdir: string) {
  const path = yield* Path.Path;

  if (app.manifest) {
    const manifest = yield* resolveDynamic(app.manifest, "Failed to create the manifest");

    const { id, version, "shell-version": shell = shellVersion, ...rest } = manifest;

    const contents = {
      id,
      name: app.name,
      version,
      "shell-version": shell,
      entry: "main.js",
      ...rest,
    };

    const json = yield* Schema.encodeEffect(ManifestJson)(contents).pipe(
      Effect.mapError(
        (cause) => new BuildError({ message: "The manifest isn't valid JSON", cause }),
      ),
    );

    yield* writeIfChanged(path.join(outdir, "gpui-shell.json"), json);
  }

  if (app.desktop) {
    const json = yield* Schema.encodeEffect(ManifestJson)(app.desktop).pipe(
      Effect.mapError(
        (cause) => new BuildError({ message: "The desktop config isn't valid JSON", cause }),
      ),
    );

    yield* writeIfChanged(path.join(outdir, "effect-gpui.json"), json);
  }

  if (app.assets) {
    const assets = yield* resolveDynamic(app.assets, "Failed to create the assets");

    for (const [name, contents] of Object.entries(assets)) {
      yield* writeIfChanged(path.join(outdir, name), contents);
    }
  }
});

const resolveTarget = Effect.fnUntraced(function* (app: AppConfig, target: Target) {
  const path = yield* Path.Path;
  const entry = target === "app" || target === "dev" ? app.entry : app.fixtures?.[target];

  if (entry === undefined) return yield* new BuildError({ message: `Unknown target ${target}` });

  return { entry, outdir: path.resolve(app.outdir ?? "dist", target) };
});

/** Prefer the app’s shell, then the local package, then the system PATH. */
const shellBinary = (app?: AppConfig) =>
  app?.shell ?? Bun.which("gpui-shell", { PATH: resolve("node_modules/.bin") }) ?? "gpui-shell";

/** Run a command with inherited stdio and fail unless it exits with 0. */
export const exec = Effect.fnUntraced(function* (command: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const options = { stdin: "inherit", stdout: "inherit", stderr: "inherit" } as const;

  const code = yield* spawner
    .exitCode(ChildProcess.make(command, args, options))
    .pipe(
      Effect.mapError((cause) => new BuildError({ message: `Failed to run ${command}`, cause })),
    );

  if (code !== 0) {
    return yield* new BuildError({ message: `${command} ${args.join(" ")} exited with ${code}` });
  }
});

export interface BuildAppOptions {
  /** `app` or a fixture name. Defaults to `app`. */
  readonly target?: Target;
  readonly hot?: boolean;
}

/** Build a target with its manifest and assets. Returns its output folder. */
export const build = Effect.fn("build")(function* (app: AppConfig, options: BuildAppOptions = {}) {
  const { entry, outdir } = yield* resolveTarget(app, options.target ?? "app");

  yield* compile(entry, outdir, { hot: options.hot, prepare: prepareApp(app, outdir) });
  yield* Console.log(`Built ${entry} in ${outdir}`);

  return outdir;
});

/** Watch the app into `<outdir>/dev` and run it with `gpui-shell run --watch`. */
export const dev = Effect.fn("dev")(function* (app: AppConfig) {
  const { entry, outdir } = yield* resolveTarget(app, "dev");

  yield* watchCompile(entry, outdir, { prepare: prepareApp(app, outdir) });
  yield* exec(shellBinary(app), ["run", outdir, "--watch"]);
}, Effect.scoped);

/** Build the app and run it once. */
export const start = Effect.fn("start")(function* (app: AppConfig) {
  const outdir = yield* build(app);

  yield* exec(shellBinary(app), ["run", outdir]);
});

export interface CheckOptions {
  /** Print the native element tree of each target. */
  readonly printSpec?: boolean;
}

/** Build the app and every fixture, then run `gpui-shell check` on each. */
export const check = Effect.fn("check")(function* (app: AppConfig, options: CheckOptions = {}) {
  for (const target of ["app", ...Object.keys(app.fixtures ?? {})]) {
    const outdir = yield* build(app, { target });
    yield* exec(shellBinary(app), [
      "check",
      outdir,
      ...(options.printSpec ? ["--print-spec"] : []),
    ]);
  }
});

/**
 * Build the app, wrap it in an unsigned macOS `.app` with `gpui-shell bundle`,
 * then, on macOS, pack that into a drag-to-install `.dmg`.
 */
export const bundle = Effect.fn("bundle")(function* (app: AppConfig) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const outdir = yield* build(app);
  const root = path.resolve(app.outdir ?? "dist");
  const out = path.join(root, "bundle");
  const icon = app.icon ? ["--icon", path.resolve(app.icon)] : [];

  yield* fs.remove(out, { recursive: true, force: true });
  yield* exec(shellBinary(app), ["bundle", "--dir", outdir, ...icon, "--out", out]);

  const bundlePath = path.join(out, `${app.name}.app`);

  if (process.platform !== "darwin") return { app: bundlePath };

  const dmg = path.join(root, `${app.name}.dmg`);
  const staging = yield* fs.makeTempDirectoryScoped({ prefix: "effect-gpui-dmg-" });

  yield* fs.copy(bundlePath, path.join(staging, `${app.name}.app`));
  yield* fs.symlink("/Applications", path.join(staging, "Applications"));

  const flags = ["-quiet", "-volname", app.name, "-srcfolder", staging, "-ov", "-format", "UDZO"];
  yield* exec("hdiutil", ["create", ...flags, dmg]);
  yield* Console.log(`Packaged ${dmg}`);

  return { app: bundlePath, dmg };
}, Effect.scoped);

// ---------------------------------------------------------------------------
// Promise API

export interface BuildOptions {
  /** Enable state restoration in a bundle run with gpui-shell --watch. */
  readonly hot?: boolean;
  /** Generate the app manifest and any assets before publishing the entry. */
  readonly prepare?: () => Promise<void>;
}

const fromPromise = (prepare: BuildOptions["prepare"]) =>
  prepare && attempt("The prepare hook failed", prepare);

/** Bundle a TypeScript app for the standard GPUI Shell sandbox. */
export function buildApp(entry: string, outdir: string, options: BuildOptions = {}) {
  return Effect.runPromise(
    compile(entry, outdir, { hot: options.hot, prepare: fromPromise(options.prepare) }),
  );
}

/** Watch the local import graph, including workspace packages and atomic editor saves. */
export async function watchBuild(
  entry: string,
  outdir: string,
  options: Omit<BuildOptions, "hot"> = {},
) {
  const scope = Scope.makeUnsafe();
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void));
  const watching = watchCompile(entry, outdir, { prepare: fromPromise(options.prepare) });

  try {
    await Effect.runPromise(Scope.provide(scope)(watching));
  } catch (error) {
    await close();
    throw error;
  }

  return () => void close();
}

/** Run a single native window until the shell or the dev command exits. */
export async function watchApp(
  entry: string,
  outdir: string,
  options: Omit<BuildOptions, "hot"> = {},
) {
  const close = await watchBuild(entry, outdir, options);

  try {
    const child = Bun.spawn([shellBinary(), "run", resolve(outdir), "--watch"], {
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
