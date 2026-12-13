import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { defineApp } from "effect-gpui/build";
import * as Cli from "effect-gpui/cli";

const app = defineApp({ name: "Counter", entry: "main.ts" });

Cli.run(app).pipe(Effect.provide(BunServices.layer), BunRuntime.runMain);
