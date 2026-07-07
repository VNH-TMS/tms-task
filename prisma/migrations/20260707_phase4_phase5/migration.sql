-- Phase 4: Task Proposals
-- Phase 5: Soft Delete support

-- ============================================================
-- Phase 5: Add soft delete columns to tasks table
-- ============================================================
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deleted_by UUID;
CREATE INDEX IF NOT EXISTS idx_tasks_deleted_at ON tasks(deleted_at);

-- ============================================================
-- Phase 4: Create task_proposals table
-- ============================================================
CREATE TABLE IF NOT EXISTS task_proposals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL,
    proposed_by UUID NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    proposal_type VARCHAR(50) NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    reviewed_by UUID,
    reviewed_at TIMESTAMP,
    feedback TEXT,
    result_task_id UUID,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_proposals_group_id ON task_proposals(group_id);
CREATE INDEX IF NOT EXISTS idx_proposals_proposed_by ON task_proposals(proposed_by);
CREATE INDEX IF NOT EXISTS idx_proposals_status ON task_proposals(status);
CREATE INDEX IF NOT EXISTS idx_proposals_group_status ON task_proposals(group_id, status);
CREATE INDEX IF NOT EXISTS idx_proposals_created_at ON task_proposals(created_at DESC);

-- Comments
COMMENT ON TABLE task_proposals IS 'Staff task proposals awaiting owner approval. Approved proposals create tasks in the hierarchy.';
COMMENT ON COLUMN task_proposals.proposal_type IS 'Type of task being proposed: subtask or individual';
COMMENT ON COLUMN task_proposals.status IS 'Review status: pending, approved, rejected';
COMMENT ON COLUMN task_proposals.result_task_id IS 'If approved, references the created task';
COMMENT ON COLUMN tasks.deleted_at IS 'Soft delete timestamp - NULL means active, non-NULL means deleted';
COMMENT ON COLUMN tasks.deleted_by IS 'User who soft-deleted this task';