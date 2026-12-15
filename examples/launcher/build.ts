import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { defineApp } from "effect-gpui/build";
import * as Cli from "effect-gpui/cli";

const app = defineApp({
  name: "Launcher",
  entry: "main.ts",
  id: "local.effect-gpui.launcher",
  version: "0.1.0",
  desktop: {
    activation: "accessory",
    window: { kind: "panel", width: 640, height: 360, visible: false, hideOnBlur: true },
  },
});

Cli.run(app).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
