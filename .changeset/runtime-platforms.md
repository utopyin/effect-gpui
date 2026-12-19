---
"effect-gpui": minor
---

Run apps in Bun or Node.js by providing the matching Effect platform layer. TypeScript checks application and fixture service requirements against the selected runtime. Use `Platform.make` to bundle a custom Effect layer on any supported engine. Provide the application platform to the declaration before calling `Cli.run`. Build services and the CLI runner are independent of the app runtime.

Migrate positional `app(Component, props, setup)` calls to `app({ name, main: import.meta.url, component: Component, props, setup })`. The result is an Effect. Use `Cli.run(main.pipe(Effect.provide(BunPlatform.layer)))` for Bun or `Cli.run(main)` for apps with no platform requirements on QuickJS. Yield the declaration before spreading its configuration into `defineApp`.
