CREATE TYPE "public"."stage" AS ENUM('Backlog', 'Active', 'Done');--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tasks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"title" varchar(120) NOT NULL,
	"stage" "stage" DEFAULT 'Backlog' NOT NULL
);
--> statement-breakpoint
INSERT INTO "tasks" ("title", "stage") VALUES
  ('Collect early feedback', 'Backlog'),
  ('Polish the keyboard shortcuts', 'Backlog'),
  ('Review the welcome flow', 'Active'),
  ('Set up the local workspace', 'Done'),
  ('Add a command menu', 'Backlog'),
  ('Fix focus after closing a dialog', 'Active'),
  ('Refine the empty state', 'Active'),
  ('Sync changes across windows', 'Done');
