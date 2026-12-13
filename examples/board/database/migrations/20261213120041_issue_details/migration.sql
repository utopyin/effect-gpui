CREATE TYPE "public"."label" AS ENUM('Feature', 'Improvement', 'Design', 'Bug');--> statement-breakpoint
CREATE TYPE "public"."priority" AS ENUM('Low', 'Medium', 'High', 'Urgent');--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "label" "label" DEFAULT 'Feature' NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "priority" "priority" DEFAULT 'Medium' NOT NULL;--> statement-breakpoint
UPDATE tasks SET label = sample.label::label, priority = sample.priority::priority
FROM (VALUES
  (1, 'Collect early feedback', 'Feature', 'Medium'),
  (2, 'Polish the keyboard shortcuts', 'Improvement', 'High'),
  (3, 'Review the welcome flow', 'Design', 'High'),
  (4, 'Set up the local workspace', 'Improvement', 'Medium'),
  (5, 'Add a command menu', 'Feature', 'Low'),
  (6, 'Fix focus after closing a dialog', 'Bug', 'Urgent'),
  (7, 'Refine the empty state', 'Design', 'Low'),
  (8, 'Sync changes across windows', 'Feature', 'High')
) AS sample(id, title, label, priority)
WHERE tasks.id = sample.id AND tasks.title = sample.title;
