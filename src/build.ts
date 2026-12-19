import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  accessSync,
  constants,
  existsSync,
  statSync,
  watch as watchPath,
  type FSWatcher,
} from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown, type RolldownOutput } from "rolldown";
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
import * as Platform from "./platform.ts";
import { hostPackage, stageBundle } from "./packaging.ts";

/** A bundle, a hook or a host command failed. */
export class BuildError extends Schema.TaggedError<BuildError>()("BuildError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const attempt = <A>(message: string, evaluate: () => PromiseLike<A>) =>
  Effect.tryPromise({ try: evaluate, catch: (cause) => new BuildError({ message, cause }) });

// ---------------------------------------------------------------------------
// Compiling one entry

export interface CompileOptions<E = never, R = never> {
  readonly platform?: Platform.Target;
  /** Enable state restoration in a bundle run with `effect-gpui-host run --watch`. */
  readonly hot?: boolean;
  /** Generate the app config and any assets before publishing the entry. */
  readonly prepare?: Effect.Effect<void, E, R>;
}

export interface BuildOutput extends RolldownOutput {
  readonly inputs: readonly string[];
}

/** Bundle a TypeScript entry into `outdir/main.js`, one module for effect-gpui-host. */
export const compile = Effect.fn("compile")(function* <E = never, R = never>(
  entry: string,
  outdir: string,
  options: CompileOptions<E, R> = {},
): Effect.fn.Return<BuildOutput, BuildError | E, R> {
  const { engine: runtime, services } = options.platform ?? Platform.embedded;

  const result = yield* attempt(`Failed to bundle ${entry}`, async () => {
    const module = services.module.startsWith("file:")
      ? fileURLToPath(services.module)
      : services.module;

    const bundle = await rolldown({
      input: resolve(entry),
      platform: runtime === "quickjs" ? "browser" : "node",
      external: runtime === "bun" ? [/^bun($|:)/] : [],
      resolve: {
        conditionNames: [
          "effect-gpui-source",
          "production",
          runtime === "quickjs" ? "browser" : runtime,
        ],
      },
      transform: {
        inject: { __EFFECT_GPUI_LAYER__: [module, services.export] },
        define: {
          __EFFECT_GPUI_HOT__: String(options.hot === true),
          __EFFECT_GPUI_ASYNC__: String(runtime !== "quickjs"),
        },
      },
      onLog(level, log, handler) {
        if (log.code === "UNRESOLVED_IMPORT") throw new Error(log.message);
        handler(level, log);
      },
    });

    try {
      const { output } = await bundle.generate({
        format: "esm",
        entryFileNames: "main.js",
        codeSplitting: false,
      });

      return { output, inputs: await bundle.watchFiles };
    } finally {
      await bundle.close();
    }
  });

  if (options.prepare) yield* options.prepare;

  // Publish main.js last. The host can reload as soon as the rename completes.
  yield* attempt(`Failed to write ${outdir}`, async () => {
    for (const file of result.output.slice().reverse()) {
      const dest = join(outdir, file.fileName);

      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest + ".tmp", file.type === "chunk" ? file.code : file.source);
      await rename(dest + ".tmp", dest);
    }
  });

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
      result.inputs.filter(
        (name) => isAbsolute(name) && !name.split(/[/\\]/).includes("node_modules"),
      ),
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

/** Desktop choices fixed before the app's script runs. */
export interface DesktopConfig {
  /** `"accessory"` hides the Dock icon, for menu bar utilities and launchers. */
  readonly activation?: "regular" | "accessory";
  readonly window?: {
    /** `"panel"` floats above other windows, on every Space, without a title bar. */
    readonly kind?: "normal" | "panel";
    readonly width?: number;
    readonly height?: number;
    /** Native corner radius in points for macOS panels with a translucent background. */
    readonly cornerRadius?: number;
    /** Show the window on launch. Defaults to `true`. */
    readonly visible?: boolean;
    /** Hide the window when it loses the keyboard. */
    readonly hideOnBlur?: boolean;
    readonly background?: "opaque" | "transparent" | "blurred";
  };
}

/** A value, or a function that computes it again for every build. */
export type Dynamic<A> = A | (() => A | PromiseLike<A>);

/** The app declaration captures its target before the build starts. */
export interface Entry {
  readonly url: string;
  readonly platform: Platform.Target;
}

export interface AppConfig {
  /** Display name for the window and packaged application. */
  readonly name: string;
  /** Reverse-DNS bundle identifier. Defaults to `local.effect-gpui.<name>`. */
  readonly id?: string;
  /** The bundle version. Defaults to `0.0.0`. */
  readonly version?: string;
  /** The app entry, built into `<outdir>/app` and `<outdir>/dev`. */
  readonly entry: Entry;
  /** Output root. Defaults to `dist`. */
  readonly outdir?: string;
  /** Extra entries, each built into `<outdir>/<name>` and checked by `check`. */
  readonly fixtures?: Readonly<Record<string, Entry>>;
  /** Extra files by path relative to the output folder, such as icons. */
  readonly assets?: Dynamic<Readonly<Record<string, string | Uint8Array>>>;
  /**
   * The effect-gpui-host executable, for a host you built with your own
   * native elements. Otherwise `EFFECT_GPUI_HOST`, a host built in this
   * repository, the installed `@effect-gpui/host-<platform>-<arch>` package, then `effect-gpui-host` on `PATH`.
   */
  readonly host?: string;
  /** A square PNG used as the `.app` icon. */
  readonly icon?: string;
  /** Window kind, size, visibility and activation. */
  readonly desktop?: DesktopConfig;
}

/** Describe an app once for `build`, `dev`, `start`, `check` and `bundle`. */
export const defineApp = <const A extends AppConfig>(app: A): A => app;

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

const ConfigJson = Schema.fromJsonString(Schema.Unknown, { space: 2 });

/** `effect-gpui.json`: what the host reads before the script runs. */
export const hostConfig = (app: AppConfig) => ({
  name: app.name,
  id: app.id ?? `local.effect-gpui.${app.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
  version: app.version ?? "0.0.0",
  ...app.desktop,
});

const prepareApp = Effect.fnUntraced(function* (
  app: AppConfig,
  outdir: string,
  platform: Platform.Target,
) {
  const path = yield* Path.Path;

  const { engine: runtime } = platform;
  const config = runtime === "quickjs" ? hostConfig(app) : { ...hostConfig(app), runtime };

  if (runtime !== "quickjs") {
    yield* writeIfChanged(path.join(outdir, "package.json"), '{"type":"module"}');
  }

  const json = yield* Schema.encodeEffect(ConfigJson)(config).pipe(
    Effect.mapError(
      (cause) => new BuildError({ message: "The app config isn't valid JSON", cause }),
    ),
  );

  yield* writeIfChanged(path.join(outdir, "effect-gpui.json"), json);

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

  const { url, platform } = entry;

  return {
    platform,
    entry: fileURLToPath(url),
    outdir: path.resolve(app.outdir ?? "dist", target),
  };
});

/**
 * The host executable: the app's own, `EFFECT_GPUI_HOST`, a local
 * build in this repository, the prebuilt package for this platform, then the PATH.
 */
export const hostBinary = (app?: AppConfig): string => {
  if (app?.host) return app.host;
  if (process.env.EFFECT_GPUI_HOST) return process.env.EFFECT_GPUI_HOST;

  const { file, specifier } = hostPackage(process.platform, process.arch);

  for (const profile of ["release", "debug"]) {
    const local = fileURLToPath(
      new URL(`../crates/host/target/${profile}/${file}`, import.meta.url),
    );

    if (existsSync(local)) return local;
  }

  try {
    const installed = fileURLToPath(import.meta.resolve(specifier));
    if (existsSync(installed)) return installed;
  } catch {
    // Not installed: fall through to PATH.
  }

  return executableOnPath(file) ?? file;
};

function executableOnPath(file: string) {
  for (const dir of process.env.PATH?.split(delimiter) ?? []) {
    const candidate = resolve(dir, file);

    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Keep looking if this PATH entry is missing or inaccessible.
    }
  }

  return undefined;
}

function runtimeBinary(runtime: "bun" | "node") {
  const running = process.versions.bun ? "bun" : "node";
  if (runtime === running) return process.execPath;
  return executableOnPath(runtime + (process.platform === "win32" ? ".exe" : ""));
}

/** Run a command with inherited stdio and fail unless it exits with 0. */
export const exec = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  { quiet = false }: { readonly quiet?: boolean } = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = quiet ? "ignore" : "inherit";
  const options = { stdin: "inherit", stdout: output, stderr: "inherit" } as const;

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

/** Build a target with its config and assets. Returns its output folder. */
export const build = Effect.fn("build")(function* (app: AppConfig, options: BuildAppOptions = {}) {
  const { entry, outdir, platform } = yield* resolveTarget(app, options.target ?? "app");

  yield* compile(entry, outdir, {
    hot: options.hot,
    platform,
    prepare: prepareApp(app, outdir, platform),
  });

  yield* Console.log(`Built ${entry} in ${outdir}`);

  return outdir;
});

/** Watch the app into `<outdir>/dev` and run it with `effect-gpui-host run --watch`. */
export const dev = Effect.fn("dev")(function* (app: AppConfig) {
  const { entry, outdir, platform } = yield* resolveTarget(app, "dev");

  yield* watchCompile(entry, outdir, { platform, prepare: prepareApp(app, outdir, platform) });
  yield* exec(hostBinary(app), ["run", outdir, "--watch"]);
}, Effect.scoped);

/** Build the app and run it once. */
export const start = Effect.fn("start")(function* (app: AppConfig) {
  const outdir = yield* build(app);

  yield* exec(hostBinary(app), ["run", outdir]);
});

export interface CheckOptions {
  /** Print the node tree of each target. */
  readonly printTree?: boolean;
}

/**
 * Build the app and every fixture, then run each without a window with
 * `effect-gpui-host check`, which fails when the app fails or renders nothing.
 */
export const check = Effect.fn("check")(function* (app: AppConfig, options: CheckOptions = {}) {
  for (const target of ["app", ...Object.keys(app.fixtures ?? {})]) {
    const outdir = yield* build(app, { target });
    yield* exec(hostBinary(app), ["check", outdir, ...(options.printTree ? ["--print-tree"] : [])]);
  }
});

const plist = (entries: Record<string, string | boolean>) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    ...Object.entries(entries).flatMap(([key, value]) => [
      `  <key>${key}</key>`,
      typeof value === "boolean" ? `  <${value}/>` : `  <string>${escapeXml(value)}</string>`,
    ]),
    "</dict>",
    "</plist>",
    "",
  ].join("\n");

const escapeXml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Converts a square PNG into `.icns` with the system's `sips` and `iconutil`. */
const makeIcon = Effect.fnUntraced(function* (png: string, icns: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const iconset = path.join(
    yield* fs.makeTempDirectoryScoped({ prefix: "effect-gpui-icon-" }),
    "icon.iconset",
  );

  yield* fs.makeDirectory(iconset);

  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = scale === 1 ? `icon_${size}x${size}.png` : `icon_${size}x${size}@2x.png`;
      const pixels = String(size * scale);
      yield* exec("sips", ["-z", pixels, pixels, png, "--out", path.join(iconset, name)], {
        quiet: true,
      });
    }
  }

  yield* exec("iconutil", ["-c", "icns", iconset, "-o", icns]);
});

/**
 * Package the app for this system. Linux and Windows get a directory with
 * the executable beside `app/`. macOS gets a signed `.app` and a `.dmg`.
 */
export const bundle = Effect.fn("bundle")(function* (app: AppConfig) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(app.outdir ?? "dist");

  // Start from an empty app folder so no stale file reaches the bundle.
  yield* fs.remove(path.join(root, "app"), { recursive: true, force: true });
  const outdir = yield* build(app);
  const host = hostBinary(app);

  if (!(yield* fs.exists(host))) {
    return yield* new BuildError({
      message: `Can't find effect-gpui-host at ${host}. Install the prebuilt host or set \`host\`.`,
    });
  }

  const { engine: runtime } = app.entry.platform;
  let bundledRuntime;

  if (runtime !== "quickjs") {
    const binary = runtimeBinary(runtime);

    if (!binary) {
      return yield* new BuildError({ message: `Cannot package ${runtime}. Install it on PATH.` });
    }

    bundledRuntime = { name: runtime, binary } as const;
  }

  const {
    app: bundlePath,
    name,
    executable,
    contents,
  } = yield* stageBundle({
    platform: process.platform,
    displayName: app.name,
    runtime: bundledRuntime,
    host,
    source: outdir,
    out: path.join(root, "bundle"),
  });

  if (!contents) {
    yield* Console.log(`Packaged ${bundlePath}`);
    return { app: bundlePath };
  }

  const config = hostConfig(app);

  const info: Record<string, string | boolean> = {
    CFBundleName: app.name,
    CFBundleDisplayName: app.name,
    CFBundleIdentifier: config.id,
    CFBundleVersion: config.version,
    CFBundleShortVersionString: config.version,
    CFBundleExecutable: executable,
    CFBundlePackageType: "APPL",
    CFBundleInfoDictionaryVersion: "6.0",
    LSMinimumSystemVersion: "11.0",
    NSHighResolutionCapable: true,
    ...(app.desktop?.activation === "accessory" && { LSUIElement: true }),
  };

  if (app.icon) {
    yield* makeIcon(path.resolve(app.icon), path.join(contents, "Resources", "AppIcon.icns"));
    info.CFBundleIconFile = "AppIcon";
  }

  yield* fs.writeFileString(path.join(contents, "Info.plist"), plist(info));
  yield* Console.log(`Packaged ${bundlePath}`);

  // Sign ad hoc so Gatekeeper accepts the copied executable on this Mac.
  yield* exec("codesign", ["--force", "--deep", "--sign", "-", bundlePath], { quiet: true });

  const dmg = path.join(root, `${name}.dmg`);
  const staging = yield* fs.makeTempDirectoryScoped({ prefix: "effect-gpui-dmg-" });

  yield* fs.copy(bundlePath, path.join(staging, `${name}.app`));
  yield* fs.symlink("/Applications", path.join(staging, "Applications"));

  const flags = ["-quiet", "-volname", name, "-srcfolder", staging, "-ov", "-format", "UDZO"];
  yield* exec("hdiutil", ["create", ...flags, dmg]);
  yield* Console.log(`Packaged ${dmg}`);

  return { app: bundlePath, dmg };
}, Effect.scoped);

// ---------------------------------------------------------------------------
// Promise API

export interface BuildOptions {
  /** Enable state restoration in a bundle run with `effect-gpui-host run --watch`. */
  readonly hot?: boolean;
  /** Generate the app config and any assets before publishing the entry. */
  readonly prepare?: () => Promise<void>;
}

const fromPromise = (prepare: BuildOptions["prepare"]) =>
  prepare && attempt("The prepare hook failed", prepare);

/** Bundle a TypeScript app for effect-gpui-host. */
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

/** Run a single native window until the host or the dev command exits. */
export async function watchApp(
  entry: string,
  outdir: string,
  options: Omit<BuildOptions, "hot"> = {},
) {
  const close = await watchBuild(entry, outdir, options);

  try {
    const child = spawn(hostBinary(), ["run", resolve(outdir), "--watch"], {
      stdio: ["inherit", "inherit", "inherit"],
    });

    const stop = () => child.kill();

    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);

    try {
      await once(child, "close");
      process.exitCode = child.exitCode ?? 1;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  } finally {
    close();
  }
}
