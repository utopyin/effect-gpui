# @effect-gpui/host-linux-arm64

The prebuilt `effect-gpui-host` for Linux on ARM64 (glibc).
`effect-gpui/build` finds it at `bin/effect-gpui-host` when installed.

Install `effect-gpui` with optional dependencies enabled to get the matching
host automatically. No Rust toolchain is required.

To rebuild from source on this platform, run `bun run host:package` at the
repository root. This copies the release executable into `bin/`.
