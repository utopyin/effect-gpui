import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Platform from "./platform.ts";

export const { services, layer } = Platform.make({
  main: import.meta.url,
  engine: "node",
  services: NodeServices.layer,
});
