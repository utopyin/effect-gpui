import { join } from "node:path";
import * as Docker from "@alchemy.run/docker";
import * as Drizzle from "@alchemy.run/drizzle";
import { hashMigrations } from "@alchemy.run/sql/SqlFile";
import * as Alchemy from "alchemy";
import { interpolate, mapEffect } from "alchemy/Output";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import { Effect, Layer, Redacted } from "effect";
import { paths } from "./drizzle.config.ts";
import { Database as DatabaseService } from "./database.ts";
import { host } from "../settings.ts";

export const databaseProviders = Layer.merge(Docker.providers(), Drizzle.providers());

// Docker.Container doesn't apply migrations. Recheck the Drizzle journal when
// the database is replaced or migration files change, including pre-generated SQL.
const Migrate = Alchemy.Action(
  "Migrate",
  ({
    url,
    migrationsFolder,
  }: {
    url: string;
    containerId: string;
    migrationsFolder: string;
    hashes: Record<string, string>;
  }) =>
    DatabaseService.pipe(
      Effect.flatMap((db) => migrate(db, { migrationsFolder })),
      Effect.provide(DatabaseService.layer(Redacted.make(url))),
      Effect.as(url),
    ),
);

export const Database = Effect.gen(function* () {
  if (yield* Alchemy.ALCHEMY_DEV) {
    const data = yield* Docker.Volume("BoardData");

    const postgres = yield* Docker.Container("Postgres", {
      image: "postgres:18",
      start: true,
      environment: {
        POSTGRES_DB: "board",
        POSTGRES_USER: "board",
        POSTGRES_PASSWORD: "board-local",
      },
      ports: [{ external: `${host}:55432`, internal: 5432 }],
      volumes: [{ hostPath: data.name, containerPath: "/var/lib/postgresql" }],
      healthcheck: { cmd: "pg_isready -U board -d board", interval: "2 seconds", retries: 15 },
    });

    const schema = yield* Drizzle.Schema("Schema", {
      dialect: "postgres",
      schema: join(import.meta.dirname, paths.schema),
      out: join(import.meta.dirname, paths.out),
    });

    const databaseUrl = yield* Migrate({
      url: interpolate`postgres://board:board-local@${host}:${postgres.ports["5432/tcp"]}/board`,
      containerId: postgres.id,
      migrationsFolder: schema.out,
      hashes: schema.out.pipe(mapEffect((dir) => hashMigrations(dir).pipe(Effect.orDie))),
    });

    return { url: databaseUrl, name: postgres.name };
  } else {
    // TODO: Provision a database for non-dev stages.
  }
});
