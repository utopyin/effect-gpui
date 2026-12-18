import { Effect, FileSystem } from "effect";
import { Message } from "./message.ts";
import { app } from "effect-gpui/app";

export default app({
  name: "Services",
  main: import.meta.url,
  component: Message,
  props: Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString("sample.txt").pipe(Effect.orDie);

    return { text };
  }),
});
