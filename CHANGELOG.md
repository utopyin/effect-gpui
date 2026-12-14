# effect-gpui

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
