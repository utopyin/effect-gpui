import { createServer } from "node:http";
import { Database } from "@board/database";
import { tasks } from "@board/database/schema";
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { asc, eq, inArray, or, sql as query } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { BoardRpc, type Change } from "../rpc.ts";
import { host, port, rpcPath } from "../settings.ts";

const storage = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.tapError((error) => Effect.logError("Database query failed", error)),
    Effect.mapError(() => "StorageUnavailable" as const),
  );

const handlers = BoardRpc.toLayer(
  Effect.gen(function* () {
    const db = yield* Database;
    const sql = yield* SqlClient.SqlClient;
    // Postgres sorts nulls last. Unpositioned issues keep their creation order.
    const order = [asc(tasks.position), asc(tasks.id)];

    const change = (input: typeof Change.Type) => {
      switch (input._tag) {
        case "Create": {
          const { _tag, ...fields } = input;
          return db.insert(tasks).values(fields).returning({ id: tasks.id });
        }
        case "Update": {
          const { _tag, id, ...fields } = input;

          return db
            .update(tasks)
            .set({
              ...fields,
              position: query`case when ${tasks.stage} = ${fields.stage} then ${tasks.position} end`,
            })
            .where(eq(tasks.id, id))
            .returning({ id: tasks.id });
        }
        case "Move":
          return Effect.gen(function* () {
            const rows = yield* db
              .select({ id: tasks.id })
              .from(tasks)
              .where(or(eq(tasks.stage, input.stage), eq(tasks.id, input.id)))
              .orderBy(...order)
              .for("update");
            const ids = rows.map((row) => row.id);
            const source = ids.indexOf(input.id);

            if (source < 0) return [];

            ids.splice(source, 1);
            const target = input.beforeId == null ? ids.length : ids.indexOf(input.beforeId);

            if (target < 0) return [];

            ids.splice(target, 0, input.id);

            const positions = query.join(
              ids.map((id, i) => query`when ${id} then ${i}::int`),
              query` `,
            );

            return yield* db
              .update(tasks)
              .set({
                stage: input.stage,
                position: query`case ${tasks.id} ${positions} end`,
              })
              .where(inArray(tasks.id, ids))
              .returning({ id: tasks.id });
          }).pipe(sql.withTransaction);
        case "Delete":
          return db.delete(tasks).where(eq(tasks.id, input.id)).returning({ id: tasks.id });
      }
    };

    return BoardRpc.of({
      ListTasks: () =>
        storage(
          db
            .select()
            .from(tasks)
            .orderBy(...order),
        ),
      ChangeTask: (input) =>
        storage(change(input)).pipe(
          Effect.flatMap((rows) =>
            rows.length ? Effect.void : Effect.fail("TaskNotFound" as const),
          ),
        ),
    });
  }),
).pipe(Layer.provide(Database.live));

const routes = RpcServer.layerHttp({ group: BoardRpc, path: rpcPath, protocol: "http" }).pipe(
  Layer.provide(handlers),
  Layer.provide(RpcSerialization.layerJson),
);

HttpRouter.serve(routes).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { host, port })),
  Layer.launch,
  NodeRuntime.runMain,
);
