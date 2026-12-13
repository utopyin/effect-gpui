---
"effect-gpui": minor
---

Add app-level build tasks and a ready-made CLI.

- `effect-gpui/build` adds `defineApp` to describe an app once: entry, fixtures, manifest, assets and icon. Effect tasks `build`, `dev`, `start`, `check` and `bundle` use it. `bundle` makes an unsigned `.app` with `gpui-shell bundle`, then a `.dmg` on macOS.
- `compile` and `watchCompile` are Effect versions of `buildApp` and `watchBuild`. The watcher stops when its scope closes. `buildApp`, `watchBuild` and `watchApp` stay as Promise helpers.
- The new `effect-gpui/cli` entry point turns an app config into an Effect CLI command with `build`, `dev`, `start`, `check` and `bundle` subcommands. You provide the platform layer, such as `BunServices.layer`.
