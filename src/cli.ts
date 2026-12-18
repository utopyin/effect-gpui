import { Context, Effect } from "effect";
import { Command, Flag } from "effect/cli";
import * as Build from "./build.ts";

/**
 * An Effect CLI command for an app with `build`, `dev`, `start`, `check` and
 * `bundle` subcommands. Provide build services to run it, for example
 * `NodeServices.layer` from `@effect/platform-node`.
 */
export const command = (app: Build.AppConfig) => {
  const targets = ["app", ...Object.keys(app.fixtures ?? {})];

  const build = Command.make(
    "build",
    {
      target: Flag.Literals("target", targets).pipe(
        Flag.withDescription("Target to build: app or a fixture"),
        Flag.withDefault("app"),
      ),
      hot: Flag.Boolean("hot").pipe(
        Flag.withDescription("Build for effect-gpui-host run --watch"),
        Flag.withDefault(false),
      ),
    },
    (options) => Build.build(app, options),
  ).pipe(Command.withDescription(`Build ${app.name} into ${app.outdir ?? "dist"}/<target>`));

  const dev = Command.make("dev", {}, () => Build.dev(app)).pipe(
    Command.withDescription("Rebuild on change and run the app with hot reload"),
  );

  const start = Command.make("start", {}, () => Build.start(app)).pipe(
    Command.withDescription("Build the app and run it"),
  );

  const check = Command.make(
    "check",
    {
      printTree: Flag.Boolean("print-tree").pipe(
        Flag.withDescription("Print the node tree of each target"),
        Flag.withDefault(false),
      ),
    },
    (options) => Build.check(app, options),
  ).pipe(Command.withDescription("Build the app and its fixtures, then run each without a window"));

  const bundle = Command.make("bundle", {}, () => Build.bundle(app)).pipe(
    Command.withDescription(`Package ${app.name} for this system (.app and .dmg on macOS)`),
  );

  return Command.make(app.name).pipe(
    Command.withDescription(`Build and run ${app.name}`),
    Command.withSubcommands([build, dev, start, check, bundle]),
  );
};

/** Resolve the application once before running the CLI with build services. */
export const run = <E>(
  application: Effect.Effect<Build.AppConfig, E, never>,
  options: { readonly version?: string } = {},
) =>
  Effect.flatMap(application.pipe(Effect.updateContext<never, never>(Context.empty)), (app) =>
    Command.run(command(app), { version: options.version ?? "0.0.0" }).pipe(Effect.asVoid),
  );
