import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import * as Build from "./build.ts";

/**
 * An Effect CLI command for an app with `build`, `dev`, `start`, `check` and
 * `bundle` subcommands. Provide a platform layer to run it, for example
 * `BunServices.layer` from `@effect/platform-bun`.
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
        Flag.withDescription("Build for gpui-shell run --watch"),
        Flag.withDefault(false),
      ),
    },
    (options) => Build.build(app, options),
  ).pipe(Command.withDescription(`Build ${app.name} into ${app.outdir ?? "dist"}/<target>`));

  const dev = Command.make("dev", {}, () => Build.dev(app)).pipe(
    Command.withDescription("Rebuild on change and run the app in GPUI Shell"),
  );

  const start = Command.make("start", {}, () => Build.start(app)).pipe(
    Command.withDescription("Build the app and run it in GPUI Shell"),
  );

  const check = Command.make(
    "check",
    {
      printSpec: Flag.Boolean("print-spec").pipe(
        Flag.withDescription("Print the native element tree of each target"),
        Flag.withDefault(false),
      ),
    },
    (options) => Build.check(app, options),
  ).pipe(Command.withDescription("Build the app and its fixtures, then run gpui-shell check"));

  const bundle = Command.make("bundle", {}, () => Build.bundle(app)).pipe(
    Command.withDescription(`Package ${app.name}.app, and ${app.name}.dmg on macOS`),
  );

  return Command.make(app.name).pipe(
    Command.withDescription(`Build and run ${app.name}`),
    Command.withSubcommands([build, dev, start, check, bundle]),
  );
};

/** Parse the process arguments and run the app command. */
export const run = (app: Build.AppConfig, options: { readonly version?: string } = {}) =>
  Command.run(command(app), { version: options.version ?? "0.0.0" }).pipe(Effect.asVoid);
