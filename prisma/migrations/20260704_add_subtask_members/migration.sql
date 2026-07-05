-- Add SubtaskMember table to track staff assigned to subtasks
-- This enables workflow: Add staff to subtask → Create individual tasks for that staff

CREATE TABLE IF NOT EXISTS subtask_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    subtask_id UUID NOT NULL,
    user_id UUID NOT NULL,
    added_by UUID NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    CONSTRAINT uq_subtask_member UNIQUE (subtask_id, user_id)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_subtask_members_subtask_id ON subtask_members(subtask_id);
CREATE INDEX IF NOT EXISTS idx_subtask_members_user_id ON subtask_members(user_id);

-- Comments for documentation
COMMENT ON TABLE subtask_members IS 'Tracks which staff are assigned to work on a subtask (Level 2). Staff must be added here before individual tasks can be created for them.';
COMMENT ON COLUMN subtask_members.subtask_id IS 'Reference to the subtask (task with task_type=subtask)';
COMMENT ON COLUMN subtask_members.user_id IS 'User ID of staff member (logical FK to tms-user service)';
COMMENT ON COLUMN subtask_members.added_by IS 'User ID who added this staff to the subtask (logical FK to tms-user service)';