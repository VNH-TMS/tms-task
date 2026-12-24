-- Add due_date to tasks and parent_task_id to task_proposals (idempotent)
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "due_date" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "idx_tasks_due_date" ON "tasks"("due_date");

ALTER TABLE "task_proposals" ADD COLUMN IF NOT EXISTS "parent_task_id" UUID;
CREATE INDEX IF NOT EXISTS "idx_proposals_parent_task_id" ON "task_proposals"("parent_task_id");
