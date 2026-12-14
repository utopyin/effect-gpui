# Launcher

A hidden panel toggled by a global shortcut, with no Dock icon. It uses
`effect-gpui/desktop`: `Desktop.hotkey` for the shortcut and `Desktop.Visible`
to show and hide the panel. [build.ts](build.ts) sets the panel window and the
accessory activation in `defineApp({ desktop })`.

```sh
bun run host       # once: builds crates/host with Rust 1.100.1
bun run launcher   # starts hidden; press ctrl+option+cmd+K
```

The panel hides when it loses the keyboard. Set `EFFECT_GPUI_HOST_DEBUG=1` to
trace desktop calls and events.
