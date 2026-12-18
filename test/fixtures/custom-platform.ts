import { Console, Effect, Layer, Path } from "effect";
import * as Platform from "effect-gpui/platform";
import { Greeting } from "./greeting.ts";

export const { services, layer } = Platform.make({
  main: import.meta.url,
  engine: "quickjs",
  services: Layer.merge(
    Path.layer,
    Layer.effect(
      Greeting,
      Effect.gen(function* () {
        yield* Effect.sleep(5);

        if (Reflect.get(globalThis, "failStartup") === "layer")
          return yield* Effect.fail("layer failed");

        yield* Effect.addFinalizer(() => Console.log("released greeting"));

        return "hello";
      }),
    ),
  ),
});
