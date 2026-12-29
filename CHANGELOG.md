# effect-gpui

## 0.6.0

### Minor Changes

- 5198c82: Run apps in Bun or Node.js by providing the matching Effect platform layer. TypeScript checks application and fixture service requirements against the selected runtime. Use `Platform.make` to bundle a custom Effect layer on any supported engine. Provide the application platform to the declaration before calling `Cli.run`. Build services and the CLI runner are independent of the app runtime.

  Migrate positional `app(Component, props, setup)` calls to `app({ name, main: import.meta.url, component: Component, props, setup })`. The result is an Effect. Use `Cli.run(main.pipe(Effect.provide(BunPlatform.layer)))` for Bun or `Cli.run(main)` for apps with no platform requirements on QuickJS. Yield the declaration before spreading its configuration into `defineApp`.

## 0.5.1

### Patch Changes

- 85666c4: Allow the full Effect 4.2 series as a peer dependency.

## 0.5.0

### Minor Changes

- 93e1bdc: Install a matching prebuilt host on macOS, glibc Linux and Windows for x64 and arm64. The bundle command now creates a portable application directory on Linux and Windows, with the executable beside its app resources.

## 0.4.0

### Minor Changes

- a5d6d2f: Focused inputs now use the text color for the native caret by default. Override it with `h.input.caretColor("#67DDF0")`. Use the typed `cursor` style for mouse pointers in place of boolean flags such as `cursor_pointer`. Enabled controls default to a pointing hand.
- 886c3b9: Run apps in effect-gpui-host, a native host that embeds QuickJS on its own thread and draws with GPUI, instead of GPUI Shell.

  - `effect-gpui/shell` is now `effect-gpui/app`. Its `setup` receives `(send, restored, window)`, and `window.focus(id)` moves the keyboard to an element by id.
  - Elements gain controlled `input`, `svg`, `img`, gradient backgrounds, and `hover`, `active`, `focusStyle`, `focused`, `tabStop`, `keys`, `tooltip`, `label` and `dragRegion`.
  - Custom native elements are Rust functions registered on your own host build with `Host::element`.
  - `defineApp` takes `id`, `version` and `host` instead of `shell` and `manifest`. `check --print-spec` is now `check --print-tree`, and `bundle` writes a signed macOS `.app` and `.dmg`.
  - `effect-gpui/desktop` adds `Maximize`, `ToggleFullscreen`, `Minimize` and `Quit` Commands.
  - On Apple Silicon Macs, installing effect-gpui now includes the matching native host as an optional dependency.

- 64bf5db: Build and watch desktop apps with Node.js and Rolldown. Run `node build.ts` with `NodeRuntime` and `NodeServices` from `@effect/platform-node`. The `compile` and `buildApp` results now expose Rolldown's `output` and an `inputs` list.

## 0.3.0

### Minor Changes

- f74e4f3: Allow apps to select a GPUI Shell executable with the `shell` option in `defineApp`.

## 0.2.0

### Minor Changes

- 80976fb: Add app-level build tasks and a ready-made CLI.

  - `effect-gpui/build` adds `defineApp` to describe an app once: entry, fixtures, manifest, assets and icon. Effect tasks `build`, `dev`, `start`, `check` and `bundle` use it. `bundle` makes an unsigned `.app` with `gpui-shell bundle`, then a `.dmg` on macOS.
  - `compile` and `watchCompile` are Effect versions of `buildApp` and `watchBuild`. The watcher stops when its scope closes. `buildApp`, `watchBuild` and `watchApp` stay as Promise helpers.
  - The new `effect-gpui/cli` entry point turns an app config into an Effect CLI command with `build`, `dev`, `start`, `check` and `bundle` subcommands. You provide the platform layer, such as `BunServices.layer`.

### Patch Changes

- ad6a9fb: Publish releases from GitHub Actions with npm trusted publishing. No code changes.

## 0.1.0

### Minor Changes

- fc1fe6c: Add the GPUI Shell renderer, scoped Effect Atom integration and Bun app bundler.
  Support per-window setup and disposal for stateful native controls, and expose
  TypeScript source to Bun alongside the compiled ESM package.
  Add native title bar drag regions and expose the shell context for focus management.
  Type font family, numeric font weight, positioning and overflow styles for native layouts.
  Expose typed mouse press, movement and release handlers, grab cursors and absolute offsets for drag interactions.
  Add Bun watch mode with session restoration for compatible root models and serializable local atoms.
