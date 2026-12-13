import { integer, pgEnum, pgTable, varchar } from "drizzle-orm/pg-core";
import { labels, priorities, stages } from "../rpc.ts";

export const stage = pgEnum("stage", stages);
export const label = pgEnum("label", labels);
export const priority = pgEnum("priority", priorities);
export const tasks = pgTable("tasks", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  title: varchar({ length: 120 }).notNull(),
  stage: stage().notNull().default("Backlog"),
  position: integer(),
  label: label().notNull().default("Feature"),
  priority: priority().notNull().default("Medium"),
});
