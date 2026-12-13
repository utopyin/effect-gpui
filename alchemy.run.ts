import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { Effect } from "effect";

export default Alchemy.Stack(
  "EffectGpui",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const docs = yield* Cloudflare.Website.Vite("Docs", {
      rootDir: "docs",
      domain: "effect-gpui.utopy.sh",
    });

    return { docs: docs.url };
  }),
);
