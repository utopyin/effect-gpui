import { Effect, type FileSystem } from "effect";
import type { Command } from "effect/cli";
import { NodeServices } from "@effect/platform-node";
import { BunServices } from "@effect/platform-bun";
import { app } from "../src/app.ts";
import * as Platform from "../src/platform.ts";
import * as Cli from "../src/cli.ts";
import * as Bun from "../src/bun.ts";
import * as Node from "../src/node.ts";
import custom from "./fixtures/custom-app.ts";
import { layer } from "./fixtures/custom-platform.ts";
import type { Greeting } from "./fixtures/greeting.ts";
import reader from "./fixtures/platform.ts";
import { Message } from "./fixtures/message.ts";

const counter = app({
  name: "Static",
  main: import.meta.url,
  component: Message,
  props: { text: "Hello" },
});

const bun = reader.pipe(Effect.provide(Bun.layer));
const node = reader.pipe(Effect.provide(Node.layer));
const embedded = Cli.run(counter).pipe(Effect.provide(NodeServices.layer));
const crossBuild = Cli.run(bun).pipe(Effect.provide(NodeServices.layer));
const reverseBuild = Cli.run(node).pipe(Effect.provide(BunServices.layer));
const missingBuild = Cli.run(bun).pipe(Effect.provide(Bun.layer));
const wrongProcess = reader.pipe(Effect.provide(NodeServices.layer));
const quickJS = reader.pipe(Effect.provide(Platform.quickJS));
const missingGreeting = custom.pipe(Effect.provide(Node.layer));
const missingFiles = reader.pipe(Effect.provide(layer));

const mixed = Effect.gen(function* () {
  return { ...(yield* reader), fixtures: { custom: (yield* custom).entry } };
});
const partial = mixed.pipe(Effect.provide(Node.layer));

const supported = Cli.run(custom.pipe(Effect.provide(layer))).pipe(
  Effect.provide(NodeServices.layer),
);

type Equal<A, B> = [A, B] extends [B, A] ? true : false;
type Expect<T extends true> = T;
type NeedsFileSystem = Platform.Runtime<FileSystem.FileSystem>;
type Accepts<A> = A extends Parameters<typeof Cli.run>[0] ? true : false;

export type PlatformChecks = [
  Expect<Equal<Accepts<typeof reader>, false>>,
  Expect<Equal<Accepts<typeof partial>, false>>,
  Expect<Equal<Accepts<typeof wrongProcess>, false>>,
  Expect<Equal<Effect.Services<typeof partial>, Platform.Runtime<Greeting>>>,
  Expect<Equal<Effect.Services<typeof supported>, never>>,
  Expect<Equal<Effect.Services<typeof missingGreeting>, Platform.Runtime<Greeting>>>,
  Expect<Equal<Effect.Services<typeof missingFiles>, NeedsFileSystem>>,
  Expect<Equal<Effect.Services<typeof reader>, NeedsFileSystem>>,
  Expect<Equal<Effect.Services<typeof embedded>, never>>,
  Expect<Equal<Effect.Services<typeof crossBuild>, never>>,
  Expect<Equal<Effect.Services<typeof reverseBuild>, never>>,
  Expect<Equal<Effect.Services<typeof wrongProcess>, NeedsFileSystem>>,
  Expect<Equal<Effect.Services<typeof quickJS>, NeedsFileSystem>>,
  Expect<Equal<Effect.Services<typeof missingBuild>, Command.Environment>>,
];
