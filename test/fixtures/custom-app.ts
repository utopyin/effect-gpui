import { Effect, Path } from "effect";
import { app } from "effect-gpui/app";
import { Message } from "./message.ts";
import { Greeting } from "./greeting.ts";

export default app({
  name: "Custom",
  main: import.meta.url,
  component: Message,
  props: Effect.gen(function* () {
    const greeting = yield* Greeting;
    const path = yield* Path.Path;

    return { text: path.join(greeting, "world") };
  }),
});
