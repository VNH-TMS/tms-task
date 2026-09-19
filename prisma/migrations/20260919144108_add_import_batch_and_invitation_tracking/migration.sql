-- Migration: add_import_batch_and_invitation_tracking
-- Adds two nullable columns to the tasks table to support Excel bulk import tracking:
--   1. import_batch_id: links tasks from the same import batch (UUID v4 stored as VARCHAR)
--   2. invitation_id:   logical FK to tms-group GroupInvitation.id (UUID, nullable)
--                       populated only when task is created with executionStatus = 'pending_assignment'
--
-- Both columns are NULLABLE — existing tasks retain NULL values, no data loss.
-- Safe to run on live database; ADD COLUMN with DEFAULT NULL is a metadata-only op in PG 11+.

-- Step 1: Add import_batch_id column
ALTER TABLE "tasks" ADD COLUMN "import_batch_id" VARCHAR(50);

-- Step 2: Add invitation_id column
ALTER TABLE "tasks" ADD COLUMN "invitation_id" UUID;

-- Step 3: Index on import_batch_id (used in bulk selects: "give me all tasks from this import")
CREATE INDEX "idx_tasks_import_batch_id" ON "tasks"("import_batch_id");

-- Step 4: Index on invitation_id (used in callback handler: "find all tasks for this invitation")
CREATE INDEX "idx_tasks_invitation_id" ON "tasks"("invitation_id");
