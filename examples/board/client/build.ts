import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { defineApp } from "effect-gpui/build";
import * as Cli from "effect-gpui/cli";

// Re-import changed asset modules in the long-running watch process.
const load = <M>(path: string): Promise<M> => import(`${path}?v=${Bun.file(path).lastModified}`);

const app = defineApp({
  name: "Orbit",
  id: "local.effect-gpui.board",
  version: "0.1.0",
  entry: "main.ts",
  outdir: "../dist",
  fixtures: { fixture: "../test/fixture.ts" },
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

Cli.run(app, { version: "0.1.0" }).pipe(Effect.provide(BunServices.layer), BunRuntime.runMain);
