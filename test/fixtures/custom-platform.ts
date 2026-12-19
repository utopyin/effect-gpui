import { Layer, Path } from "effect";
import * as Platform from "effect-gpui/platform";
import { Greeting } from "./greeting.ts";

export const { services, layer } = Platform.make({
  main: import.meta.url,
  engine: "quickjs",
  services: Layer.merge(Path.layer, Layer.succeed(Greeting, "hello")),
});
