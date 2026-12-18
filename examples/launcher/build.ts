import main from "./main.ts";
import * as Platform from "effect-gpui/bun";
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import * as Cli from "effect-gpui/cli";

const dev = process.argv[2] === "dev";

if (dev) console.log("[Launcher] Press Alt+Space (Option+Space on macOS) to toggle the panel.");

const launcher = main.pipe(
  Effect.provide(Platform.layer),
  Effect.map((app) => ({
    ...app,
    assets: {
      "search.svg":
        '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="7.5"/><path d="M16 16l5 5"/></svg>',
      "shapes.svg":
        '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><circle cx="13.5" cy="6" r="4" fill="currentColor" data-color="color-2"></circle><rect x="4" y="10" width="7" height="7" rx="1.75" ry="1.75" fill="currentColor"></rect><path d="M7.963,7.373c.222-.387,.221-.867-.004-1.252L5.33,1.611c-.454-.775-1.705-.775-2.159,0,0,0,0,0,0,0L.541,6.121c-.225,.385-.226,.865-.004,1.252,.223,.387,.638,.627,1.084,.627H6.879c.446,0,.861-.24,1.084-.627Z" fill="currentColor"></path></svg>',
      "mark.svg":
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><path d="M10 1l9 9-2 2-9-9zM6 5l9 9-2 2-9-9zM3 9l8 8-2 2-8-8z"/></svg>',
    },
    desktop: dev
      ? {
          ...app.desktop,
          window: { ...app.desktop?.window, visible: true },
        }
      : app.desktop,
  })),
);

Cli.run(launcher).pipe(Effect.provide(BunServices.layer), BunRuntime.runMain);
