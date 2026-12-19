import * as BunServices from "@effect/platform-bun/BunServices";
import * as Platform from "./platform.ts";

export const { services, layer } = Platform.make({
  main: import.meta.url,
  engine: "bun",
  services: BunServices.layer,
});
