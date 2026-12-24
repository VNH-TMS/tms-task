-- Additive zero-downtime migration: add start_date to tasks and start_date/due_date to task_proposals
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "start_date" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "idx_tasks_start_date" ON "tasks"("start_date");

ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "start_date" TIMESTAMP(3);
ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "due_date" TIMESTAMP(3);
