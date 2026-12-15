import { ALCHEMY_DEV, type Output } from "alchemy";
import * as Command from "alchemy/Command";
import { Effect } from "effect";

export const Client = Effect.fn(function* (server: { url: Output<string | undefined> }) {
  if (yield* ALCHEMY_DEV) {
    return yield* Command.Dev("Desktop", {
      cwd: import.meta.dirname,
      command: "bun run dev",
      env: { API_URL: server.url },
    });
  } else {
    // TODO: Package the desktop app for non-dev stages.
  }
});
