// The bridge to effect-gpui-host, installed by its prelude as `__runtime`.
// Outside the host, such as in `bun run test`, there is no bridge and `runtime`
// is undefined.

/** A desktop or window event pushed by the host. */
export type HostEvent =
  | { readonly type: "hotkey"; readonly id: number; readonly state: "pressed" | "released" }
  | { readonly type: "window"; readonly visible: boolean };

/** What the application registers for the host to drive. */
export interface Application {
  start(): void | Promise<void>;
  dispatch(event: string): void;
  dispose(): void;
  disposed: boolean;
}

export interface Runtime {
  readonly native: true;
  /** This runtime's number. Its node ids start at `session * 2 ** 32`. */
  readonly session: number;
  /** A synchronous host call. Throws the host's error. */
  call(name: string, args?: unknown): any;
  /** An asynchronous host call. */
  start(name: string, args?: unknown): Promise<any>;
  commit(json: string): void;
  listen(listener: (event: HostEvent) => void): () => void;
  app: Application | undefined;
}

declare global {
  var __runtime: Runtime | undefined;
}

export const runtime: Runtime | undefined = globalThis.__runtime?.native
  ? globalThis.__runtime
  : undefined;

/** The host bridge, or an error that names the missing host. */
export function host(feature: string): Runtime {
  if (!runtime) throw new Error(`${feature} needs effect-gpui-host`);
  return runtime;
}

/** Strings that outlive a hot reload, kept by the host process. */
export const session: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
  getItem: (key) => (runtime?.call("storage.get", [key]) as string | null) ?? null,
  setItem: (key, value) => void runtime?.call("storage.set", [key, value]),
  removeItem: (key) => void runtime?.call("storage.remove", [key]),
};
