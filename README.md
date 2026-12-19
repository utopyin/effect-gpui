<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-white.svg">
    <img src="assets/logo-black.svg" height="56" alt="Effect GPUI">
  </picture>
</p>

<p align="center">
  Native desktop apps with <a href="https://ui.effect.website/">Effect UI</a>,
  drawn by <a href="https://gpui.rs/">GPUI</a>.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/effect-gpui"><img src="https://img.shields.io/npm/v/effect-gpui" alt="npm"></a>
  <a href="docs/content/docs"><img src="https://img.shields.io/badge/docs-read-blue" alt="Docs"></a>
</p>

---

effect-gpui renders [Effect UI](https://ui.effect.website/) components as
native GPUI views. Your app runs in embedded QuickJS by default, or in a
Bun or Node.js child process managed by the [Rust host](crates/host). Effect handles components, keyed
updates and atom subscriptions on a JS thread. Each committed update crosses
to the UI thread as node records, and GPUI draws them.

- **Effect components.** Typed models, messages and commands with `Gpui.component`.
- **Effect Atom.** Share state across components with `UiAtom.share`.
- **Native controls.** Layout containers, controlled text inputs, SVG, images and GPUI Base buttons, links, checkboxes, switches, radios and toggles. Add your own native elements in Rust.
- **Desktop integration.** Window visibility, global shortcuts, full screen and panel windows from `effect-gpui/desktop`.
- **Hot reload.** Rebuild on save and keep the root model and serializable atoms.
- **One-command builds.** Describe the app once, then build, run, check or package it for the current desktop with the Effect CLI.

> [!WARNING]
> Effect UI is experimental. The `effect` peer dependency stays within the 4.2 series.

## Install

```sh
bun add effect-gpui effect@~4.2.0
bun add -D @effect/platform-node@~4.2.0
```

Keep optional dependencies enabled to install the matching native host.
Prebuilt hosts target macOS, Windows and glibc Linux on x64 and arm64.
You can run and bundle apps on these targets without Rust.

For a custom host, build from the matching release with
`bun install` and `bun run host` (rustup and Rust 1.100.1). Set
`EFFECT_GPUI_HOST` or `host` in `defineApp` to the resulting
`crates/host/target/release/effect-gpui-host` binary.

## Application runtimes

Provide the runtime layer to the app declaration and the build services to the CLI.
The [launcher](examples/launcher) uses Bun to read the filesystem.

```ts
import { Effect } from "effect";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import * as BunPlatform from "effect-gpui/bun";
import * as Cli from "effect-gpui/cli";
import app from "./main.ts";

const application = app.pipe(Effect.provide(BunPlatform.layer));

Cli.run(application).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
```

Install `@effect/platform-bun@~4.2.0` for Bun, or use `effect-gpui/node`
with `@effect/platform-node@~4.2.0` for Node.js. The chosen executable must
be on PATH during development. The bundle command includes it with the app.
Import `app` from `effect-gpui/app` to use the selected services in
the root component or its initial props Effect without providing them again.
Apps with no platform requirements default to QuickJS. The CLI layer only supplies build services.
Use [`Platform.make`](docs/content/docs/api/cli.mdx#custom-application-services)
to supply your own application layer. Its output determines which services
the app can require.
See [runtime selection](docs/content/docs/api/cli.mdx#choosing-a-runtime)
for custom layers and process boundaries.

## Quick start

```ts
// main.ts
import { Schema } from "effect";
import { Atom } from "effect/reactivity";
import { UiAtom } from "effect/ui";
import { Gpui } from "effect-gpui";
import { app } from "effect-gpui/app";

const count = Atom.make(0).pipe(Atom.serializable({ key: "Count", schema: Schema.Finite }));
const Count = UiAtom.share(count, { name: "Count", schema: Schema.Finite });

const Counter = Gpui.component({
  name: "Counter",
  model: Schema.Null,
  message: Schema.Literal("Increment"),
  reads: { count: Count },
}).make({
  init: () => null,
  update: ($) => $.run(Count.set($.reads.count + 1)),
  view: (h) =>
    h.column
      .style({ size_full: true, items_center: true, justify_center: true })
      .children(
        h.button
          .style({ px: 16, py: 10, rounded: 8, bg: "#6355D8", text_color: "#FFFFFF" })
          .on("click", "Increment")
          .children(`Count: ${h.reads.count}`),
      ),
});

export default app({ name: "Counter", main: import.meta.url, component: Counter, props: {} });
```

```ts
// build.ts
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import * as Cli from "effect-gpui/cli";
import app from "./main.ts";

Cli.run(app).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
```

```sh
bun build.ts dev     # open a window with hot reload
bun build.ts start   # one-shot build and run
bun build.ts bundle  # portable folder on Linux and Windows, .app and .dmg on macOS
```

`bun build.ts check` runs the app in the host without a window, for CI.

## Examples

<img src="examples/board/board.png" alt="Orbit issue board" width="720">

| Application                                                                         | Open a window      | Check without a window   |
| ----------------------------------------------------------------------------------- | ------------------ | ------------------------ |
| [Counter](examples/counter/main.ts) with a shared atom                              | `bun run example`  | `bun run example:check`  |
| [Orbit issue board](examples/board/README.md) with Effect RPC, Drizzle and Postgres | `bun run board`    | `bun run board:check`    |
| [Launcher](examples/launcher/README.md), a macOS app picker with fuzzy search       | `bun run launcher` | `bun run launcher:check` |

Run `bun install` and `bun run host` at the repository root first. The board
needs Docker. The checks need no window and no database.

## Documentation

The docs live in [`docs/`](docs/content/docs) and cover components, elements and
styling, events, atoms, native elements, hot reload, mounting and the full API.
Run them locally with `bun run docs`.

| Entry point           | Contents                                                      |
| --------------------- | ------------------------------------------------------------- |
| `effect-gpui`         | `Gpui` (components, tags, event types) and `GpuiHost`         |
| `effect-gpui/app`     | `app()`, which registers the window's root component          |
| `effect-gpui/desktop` | Window visibility, global shortcuts and window operations     |
| `effect-gpui/build`   | `defineApp`, Effect build tasks and Promise helpers           |
| `effect-gpui/cli`     | An Effect CLI with `build`, `dev`, `start`, `check`, `bundle` |

## Development

```sh
bun install          # install tools and patch TypeScript with effect-tsgo
bun run host         # build effect-gpui-host with Rust 1.100.1
bun run check        # Oxlint, Oxfmt and type checks with Effect diagnostics
bun run test
bun run build
bun run example:check
bun run board:check
```

Use `.ts` extensions for relative imports in source. `bun run fix` applies lint
fixes and formats the workspace. Add a changeset with `bun run changeset` for
each user-facing change. See [Contributing](docs/content/docs/contributing.mdx)
for the release process.
