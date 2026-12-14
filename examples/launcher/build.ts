import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { defineApp } from "effect-gpui/build";
import * as Cli from "effect-gpui/cli";

const app = defineApp({
  name: "Launcher",
  entry: "main.ts",
  // Built by `bun run host` at the repository root.
  shell: "../../crates/host/target/release/effect-gpui-host",
  manifest: { id: "local.effect-gpui.launcher", version: "0.1.0" },
  desktop: {
    activation: "accessory",
    window: { kind: "panel", width: 640, height: 360, visible: false, hideOnBlur: true },
  },
});

Cli.run(app).pipe(Effect.provide(BunServices.layer), BunRuntime.runMain);
