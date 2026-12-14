---
"effect-gpui": minor
---

Run apps in effect-gpui-host, a native host that embeds QuickJS on its own thread and draws with GPUI, instead of GPUI Shell.

- `effect-gpui/shell` is now `effect-gpui/app`. Its `setup` receives `(send, restored, window)`, and `window.focus(id)` moves the keyboard to an element by id.
- Elements gain controlled `input`, `svg`, `img`, gradient backgrounds, and `hover`, `active`, `focusStyle`, `focused`, `tabStop`, `keys`, `tooltip`, `label` and `dragRegion`.
- Custom native elements are Rust functions registered on your own host build with `Host::element`.
- `defineApp` takes `id`, `version` and `host` instead of `shell` and `manifest`. `check --print-spec` is now `check --print-tree`, and `bundle` writes a signed macOS `.app` and `.dmg`.
- `effect-gpui/desktop` adds `Maximize`, `ToggleFullscreen`, `Minimize` and `Quit` Commands.
- On Apple Silicon Macs, installing effect-gpui now includes the matching native host as an optional dependency.
