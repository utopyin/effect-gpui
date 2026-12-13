import { Client } from "@board/client/resource";
import { Database, databaseProviders } from "@board/database/resource";
import { Server } from "@board/server/resource";
import * as Alchemy from "alchemy";
import * as Command from "alchemy/Command";
import { Effect, Layer } from "effect";

export default Alchemy.Stack(
  "GpuiBoard",
  {
    state: Alchemy.localState(),
    providers: Layer.merge(databaseProviders, Command.providers()),
  },
  Effect.gen(function* () {
    const database = yield* Database;
    if (!database) return {};

    const server = yield* Server(database);
    if (!server) return {};

    yield* Client(server);

    return { api: server.url, postgres: database.name };
  }),
);
