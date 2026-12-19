import fixture from "./fixture.ts";
import main from "./main.ts";
import { stat } from "node:fs/promises";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { defineApp } from "effect-gpui/build";
import * as Cli from "effect-gpui/cli";

// Re-import changed asset modules in the long-running watch process.
const load = async <M>(path: string): Promise<M> => {
  const url = new URL(path, import.meta.url);
  url.searchParams.set("v", String((await stat(url)).mtimeMs));
  return import(url.href);
};

const app = Effect.gen(function* () {
  return defineApp({
    ...(yield* main),
    outdir: "../dist",
    fixtures: { fixture: (yield* fixture).entry },
    icon: "icon.png",
    assets: async () => {
      const { icons } = await load<typeof import("./icons.ts")>("./icons.ts");

      return Object.fromEntries(
        Object.entries(icons).map(([name, body]) => [
          `icons/${name}.svg`,
          `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18" fill="black">${body}</svg>`,
        ]),
      );
    },
  });
});

Cli.run(app, { version: "0.1.0" }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
