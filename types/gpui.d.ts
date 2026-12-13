// Build-time subset of the modules provided by gpui-shell. The CLI generates
// the full declarations next to each application's main.js.
declare module "gpui-kit" {
  export type Element = import("../src/GpuiHost.ts").NativeElement;
  export abstract class View {
    abstract render(): Element | string;
  }
  export interface NativeElement extends Element {
    id(id: string): void;
  }
  export function div(): NativeElement;
}
declare module "gpui-base" {
  import { div } from "gpui-kit";
  export const h_flex: typeof div;
  export const v_flex: typeof div;
  interface Control {
    new: (id: string) => ReturnType<typeof div>;
  }
  export const Button: Control;
  export const Link: Control;
  export const Checkbox: Control;
  export const Switch: Control;
  export const Radio: Control;
  export const Toggle: Control;
}
