import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { defineApp } from "effect-gpui/build";
import * as Cli from "effect-gpui/cli";

const app = defineApp({ name: "Counter", entry: "main.ts" });

Cli.run(app).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
