# @effect-gpui/host-darwin-arm64

The prebuilt `effect-gpui-host` for macOS on Apple silicon. `effect-gpui/build`
finds it at `bin/effect-gpui-host` when it's installed.

`bun run host:package` builds the release host and copies it into `bin/`. The
package stays private until a macOS release job publishes it.
