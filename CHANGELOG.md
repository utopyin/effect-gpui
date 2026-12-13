# effect-gpui

## 0.1.0

### Minor Changes

- fc1fe6c: Add the GPUI Shell renderer, scoped Effect Atom integration and Bun app bundler.
  Support per-window setup and disposal for stateful native controls, and expose
  TypeScript source to Bun alongside the compiled ESM package.
  Add native title bar drag regions and expose the shell context for focus management.
  Type font family, numeric font weight, positioning and overflow styles for native layouts.
  Expose typed mouse press, movement and release handlers, grab cursors and absolute offsets for drag interactions.
  Add Bun watch mode with session restoration for compatible root models and serializable local atoms.
