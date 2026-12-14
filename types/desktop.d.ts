// The module lent by effect-gpui-host (crates/host/src/desktop.rs). The host
// also generates these declarations next to each application's main.js.
declare module "effect-gpui-desktop" {
  export type DesktopEvent =
    | { type: "hotkey"; id: number; state: "pressed" | "released" }
    | { type: "window"; visible: boolean };

  export function subscribe(): number;
  export function unsubscribe(subscription: number): void;
  export function next_event(subscription: number): Promise<DesktopEvent>;
  export function show(): void;
  export function is_visible(): boolean;
  export function hide(): void;
  export function register_hotkey(accelerator: string): number;
  export function unregister_hotkey(id: number): void;
}
