import { Context, Effect, Layer, Option } from "effect";

/** Execution modes understood by the stock Rust host. Services are independent of this choice. */
export type HostEngine = "quickjs" | "bun" | "node";

export interface Target {
  readonly engine: HostEngine;
  readonly services: { readonly module: string; readonly export: string };
}

/** Services available in the application process, distinct from the CLI's own services. */
export interface Runtime<out R = unknown> {
  readonly "effect-gpui/Runtime": R;
}

/** Distribute over the requirements so errors name just the missing services. */
export type Required<R> = R extends unknown ? Runtime<R> : never;

const key = <R>() => Context.Service<Runtime<R>, Target>("effect-gpui/Runtime");
const select = <R>(target: Target) => Layer.succeed(key<R>(), target);

export const embedded: Target = {
  engine: "quickjs",
  services: { module: "effect/Layer", export: "empty" },
};

export const current = Effect.serviceOption(key<never>()).pipe(
  Effect.map(Option.getOrElse(() => embedded)),
);

/**
 * Export { services, layer } from a platform module. Provide layer to the app
 * declaration. The bundler imports services into the application process.
 */
export const make = <R, E>(options: {
  readonly main: string;
  readonly engine: HostEngine;
  readonly services: Layer.Layer<R, E>;
}) => ({
  services: options.services,
  layer: select<R>({
    engine: options.engine,
    services: { module: options.main, export: "services" },
  }),
});

export const quickJS = select<never>(embedded);
