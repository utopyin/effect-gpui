<img src="assets/icon.svg" width="64" height="64" alt="">

# effect-gpui

Build native desktop views with [Effect UI](https://effect.website/blog/releases/effect/42)
and [GPUI Shell](https://gpui-kit.com/shell/). Effect handles components, keyed
updates and atom subscriptions. The host keeps a tree of stable nodes and turns
each committed update into a fresh native GPUI description.

Tested with Effect 4.2.1, Bun 1.4.4 and GPUI Shell 0.13.0. Effect UI is
experimental. The peer dependency stays within the 4.2 series.

## Examples

Run `bun install` at the repository root. Each example is a private Bun workspace
with its own package manifest and a workspace dependency on `effect-gpui`.

| Application                                                                         | Open desktop window | Hidden native check     |
| ----------------------------------------------------------------------------------- | ------------------- | ----------------------- |
| [Counter](examples/counter/main.ts) with a shared atom                              | `bun run example`   | `bun run example:check` |
| [Orbit issue board](examples/board/README.md) with Effect RPC, Drizzle and Postgres | `bun run board`     | `bun run board:check`   |

The first shell invocation downloads the runtime. Set `GPUI_SHELL_VERSION=v0.13.0`
to select the tested version. Both checks use GPUI Shell's hidden window and
need no database. `bun run board:native` runs the Linux shell on a virtual
display inside Docker and drives it with real input events. For a live test with no desktop window, start Docker and run
`bun run board:headless`, then `bun run board:test` in another terminal.

## Write an app

With `effect-gpui` and `effect` installed, create `main.ts` with a default export
for GPUI Shell. Use `UiAtom.share` from Effect UI to read or write an Effect atom.

```ts
import { Schema } from "effect";
import { Atom } from "effect/reactivity";
import { UiAtom } from "effect/ui";
import { Gpui } from "effect-gpui";
import { app } from "effect-gpui/shell";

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

export default app(Counter, {});
```

Bundle the app with Bun and run it with GPUI Shell.

```sh
bun -e 'import { buildApp } from "effect-gpui/build"; await buildApp("main.ts", "dist/app")'
bunx gpui-shell run ./dist/app
```

`buildApp` emits one ES module and leaves the shell's built-in imports external.
It also gives Effect's service prototype a writable `toString` slot during bundling.
This lets Effect initialize under the shell's frozen built-ins without editing
installed dependencies or requiring `--dev`.

## Hot reload

Both example commands watch client code by default. To enable the same workflow
in another Bun project, install `gpui-shell` and run this build script with Bun.

```ts
import { watchApp } from "effect-gpui/build";

await watchApp("main.ts", "dist/dev");
```

Bun watches local imports, including workspace source. A build error leaves the
last working bundle running. On a successful build, GPUI Shell reloads the JS
runtime in the same window. The adapter restores compatible state from the
window's session storage. Closing the window ends the session.

- The root model is checked against the new component's name and model schema.
  Use the component's `restore` function to omit transient state or `restore: false`
  to start with a fresh model. Child components mount fresh and init commands run again.
- Use `Atom.serializable` with a stable key and schema for local atoms.
  Async results are skipped so queries fetch fresh data and mutations aren't replayed.
- The optional setup callback receives `(send, cx, restored)`. Use the restored
  model to recreate native state such as the [board's title input](examples/board/client/main.ts).

For a separately managed shell, `await watchBuild(entry, outdir)` returns a
function that stops the watcher. Run the shell with `--watch` on that directory.
One-shot `buildApp` builds omit hot reload by default.

## Elements and events

- Place `h.row.dragRegion().style({ h: 40, flex_none: true })` at the very top
  of the window to make it movable. The platform handles dragging and title bar
  double-clicks. Keep buttons and other interactive controls outside that area.
- Use `h.div`, `h.row` and `h.column` for layout. Strings become text children.
- `h.button`, `h.link`, `h.checkbox`, `h.switch`, `h.radio` and `h.toggle` use the
  unstyled GPUI Base controls. Set `.prop("checked", value)` on a checkbox,
  switch or radio and `.prop("pressed", value)` on a toggle. Read the next
  boolean with `.on("change", checked => ...)`.
- Set `font_family`, `font_weight`, `text_size` and `line_height` on a container
  to share typography across its children. The font family must be available to
  the shell. A numeric line height is a multiplier. Use `"18px"` for a fixed height.
- `.style()` takes common GPUI method names. A flag such as `items_center: true`
  calls the corresponding no-argument method. Use `.prop(name, value)` for a
  single-argument native method and `.attr(name, value)` for a string argument.
- `.on("click", message)` and `.on("click", event => message)` both dispatch
  through Effect UI. The innermost matching handler receives the event. The
  host also supports `hover`, `key_down` and `key_up` on native controls that
  deliver them. Keyboard events require a focus path.
- Use `mouse_down` and `mouse_up` for left-button presses and releases.
  `mouse_move` reports movement over an element. Each event includes a
  window-relative `position`. Use `local_position` and `bounds` for hit testing
  within a painted element, as in the [board](examples/board/client/layout.ts).
- Use `.key(key)` on reordered siblings. The host generates stable native IDs
  for retained nodes. Use `.id(name)` to supply one explicitly.

To register another control, pass a factory to `app` and reference its name
with `h.el`. The factory runs each render and must return a fresh native builder.

```ts
import { Button } from "gpui-component";

// In the component's view, use h.el("action").prop("label", "Save").on("click", ...)
export default app(Editor, {}, { elements: { action: (id) => Button.new(id) } });
```

The shell generates `gpui-kit.d.ts` in the app output directory. Include it in
your TypeScript project when importing shell modules directly. Custom events
should follow the shell's `(payload, cx)` callback convention.

## Mounting and lifetime

`app(Component, props, options)` returns a shell view class. Pass plain initial
props. Each view owns an atom registry unless you supply `options.registry`.
Use `options.onEmit` for component outputs. For per-window native state, pass
a setup function as the third argument. It receives a typed `send` callback and the
shell context for setting up focus handles and timers. It returns options, including an optional `onDispose` cleanup. The
[board input](examples/board/client/main.ts) keeps a single native `InputState`
across renders this way.

The shell adapter also works around a QuickJS JIT error in Shell 0.13.0 that
can interrupt repeated input and asynchronous atom updates. It clears stale
exception state at callback boundaries before calling application code.

The shell's root view lives for the app's lifetime. Shell 0.13 exposes no automatic view teardown callback. If you
manage a view instance yourself, call `await view.dispose()` to close its scope.

For embedding or testing, `GpuiHost.mount(Component, props, { notify })` is a
scoped Effect returning `{ root, registry, container }`. It accepts a registry
and `onEmit` too. Use `root.send` or `root.setProps` to drive the component and
`GpuiHost.render(container, factories)` to build a native tree. Closing the scope
unmounts the root and releases its subscriptions. A caller-supplied registry
stays usable. Refs and element mounts receive stable `GpuiHost.Node` objects.

## Development and releases

Use `.ts` extensions for relative imports in source. Bun loads the source directly.
TypeScript rewrites relative extensions to `.js` when emitting ESM into `dist/lib`.

Run `bun install` to install the tools and patch the workspace TypeScript compiler
with `effect-tsgo`. Zed uses the same Effect language service, applies Oxlint fixes
and formats with Oxfmt on save. The project settings live in [`.zed/settings.json`](.zed/settings.json).

- `bun run check` runs `check:lint` (Oxlint and Oxfmt) and `check:types`
  (TypeScript Rust via `effect-tsgo tsrs --build`, including Effect diagnostics).
- `bun run fix` applies safe lint fixes and formats the workspace.
- `bun run test:lint` tests the custom workspace and statement spacing rules
  with Node's test runner and native TypeScript support.

```sh
bun run check
bun run test:lint
bun test
bun run build
bun run example:check
bun run board:check
```

Run `bun run changeset` with each user-facing change. Review the release plan
with `bun run changeset status`. Run `bun run version-packages` to consume pending
changesets, update the changelog and refresh the Bun lockfile. Commit those
changes before running `bun run release` with npm publishing credentials. That
command runs the checks and tests, builds the package and runs `changeset publish`.
