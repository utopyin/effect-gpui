// Only the shell APIs used by this example. Full declarations land in dist/app.
declare module "gpui-base" {
  interface InputState {
    value(): string;
    set_value(text: string): void;
    on(event: "change" | "submit" | "focus" | "blur", handler: () => void): boolean;
    release(): boolean;
  }
  export const InputState: { new: (options: { placeholder: string }) => InputState };
  export const Input: { new: (state: InputState) => import("gpui-kit").Element };
}
declare module "gpui-kit" {
  export function svg(path: string): Element;
  export interface Background {}
  export interface BackgroundStop {}
  export const Background: {
    stop(color: `#${string}`, percentage: number): BackgroundStop;
    linear_gradient(angle: number, from: BackgroundStop, to: BackgroundStop): Background;
  };
  export interface NativeElement extends Element {
    bg(background: Background): this;
    on_key_down(handler: (event: import("effect-gpui").Gpui.KeyEvent) => void): this;
    tab_stop(value: boolean): this;
    track_focus(handle: ReturnType<import("effect-gpui/shell").AppContext["focus_handle"]>): this;
  }
}
interface Window {
  focus_next(): void;
  is_maximized(): boolean;
  zoom_window(): void;
  is_fullscreen(): boolean;
  toggle_fullscreen(): void;
}
