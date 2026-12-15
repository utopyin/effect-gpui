import { ALCHEMY_DEV, type Output } from "alchemy";
import * as Command from "alchemy/Command";
import { Effect } from "effect";
import { port } from "../settings.ts";

export const Server = Effect.fn(function* (database: { url: Output<string> }) {
  if (yield* ALCHEMY_DEV) {
    return yield* Command.Dev("Api", {
      cwd: import.meta.dirname,
      command: "bun run dev",
      port,
      env: { DATABASE_URL: database.url },
    });
  } else {
    // TODO: Deploy the API for non-dev stages.
  }
});
