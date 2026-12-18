import main from "./main.ts";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import * as Cli from "effect-gpui/cli";

Cli.run(main).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
