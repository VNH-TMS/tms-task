-- Migration: Add Evidence System & 3-Tier Hierarchy Support
-- Date: 2026-07-04
-- Description: Add requires_evidence, evidence_url, order_index columns
--              Update task_type to support 'subtask' and 'individual'
--              Add new indexes for performance

-- Step 1: Add new columns (nullable first to avoid issues with existing data)
ALTER TABLE tasks 
  ADD COLUMN IF NOT EXISTS requires_evidence BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS evidence_url TEXT,
  ADD COLUMN IF NOT EXISTS order_index INTEGER;

-- Step 2: Update existing 'individual' task_type to new convention
-- Old: context='group' + task_type='individual' (was used for assigned tasks)
-- Keep them as 'individual' but they're now considered flat assigned tasks
-- New individual tasks will be children of subtasks

-- Step 3: Add new indexes for performance
CREATE INDEX IF NOT EXISTS idx_tasks_task_type ON tasks(task_type);
CREATE INDEX IF NOT EXISTS idx_tasks_group_type ON tasks(group_id, task_type);
CREATE INDEX IF NOT EXISTS idx_tasks_parent_type ON tasks(parent_task_id, task_type);

-- Step 4: Add comments for documentation
COMMENT ON COLUMN tasks.requires_evidence IS 'If true, staff must upload evidence before marking task as done';
COMMENT ON COLUMN tasks.evidence_url IS 'URL or file path to uploaded proof (images, documents)';
COMMENT ON COLUMN tasks.order_index IS 'Display order for subtasks under parent task';
COMMENT ON COLUMN tasks.task_type IS 'Type: personal | group | subtask | individual';

-- Step 5: Verify migration
DO $$
BEGIN
  -- Check if columns exist
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_name = 'tasks' AND column_name = 'requires_evidence'
  ) THEN
    RAISE EXCEPTION 'Migration failed: requires_evidence column not found';
  END IF;
  
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_name = 'tasks' AND column_name = 'evidence_url'
  ) THEN
    RAISE EXCEPTION 'Migration failed: evidence_url column not found';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_name = 'tasks' AND column_name = 'order_index'
  ) THEN
    RAISE EXCEPTION 'Migration failed: order_index column not found';
  END IF;

  RAISE NOTICE 'Migration completed successfully';
END $$;