import { PgClient } from "@effect/sql-pg";
import * as Drizzle from "drizzle-orm/effect-postgres";
import { Config, Context, Effect, Layer, type Redacted, Schedule } from "effect";

export class Database extends Context.Service<Database, Drizzle.EffectPgDatabase>()(
  "board/Database",
) {
  static layer(url: Redacted.Redacted<string>) {
    // Drizzle and SqlClient must share a pool for transactions to cover both.
    return Layer.effect(Database, Drizzle.makeWithDefaults()).pipe(
      Layer.provideMerge(
        PgClient.layer({
          url,
          // Docker can publish its port before Postgres accepts connections.
          connectRetrySchedule: Schedule.spaced("500 millis"),
          acquireTimeout: "20 seconds",
        }),
      ),
    );
  }

  static readonly live = Layer.unwrap(Effect.map(Config.Redacted("DATABASE_URL"), Database.layer));
}
