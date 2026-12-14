# @effect-gpui/host-darwin-arm64

The prebuilt `effect-gpui-host` for macOS on Apple silicon. `effect-gpui/build`
finds it at `bin/effect-gpui-host` when it's installed.

Install `effect-gpui` with optional dependencies enabled to get the matching
host automatically. No Rust toolchain is required.

To rebuild from source on Apple Silicon, run `bun run host:package` at the
repository root. This copies the release executable into `bin/`.
