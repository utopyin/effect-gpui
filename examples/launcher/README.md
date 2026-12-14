# Launcher

A hidden panel toggled by a global shortcut, with no Dock icon. It runs in
`effect-gpui-host`, the GPUI Shell build with desktop integration in
[`crates/host`](../../crates/host).

```sh
bun run host       # once: builds crates/host with Rust 1.100.1
bun run launcher   # starts hidden; press ctrl+option+cmd+K
```

The panel hides when it loses the keyboard. Set `EFFECT_GPUI_HOST_DEBUG=1` to
trace desktop calls and events.
