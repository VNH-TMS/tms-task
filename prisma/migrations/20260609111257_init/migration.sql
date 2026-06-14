-- CreateTable
CREATE TABLE "tasks" (
    "id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "context" VARCHAR(50) NOT NULL,
    "task_type" VARCHAR(50) NOT NULL,
    "owner_id" UUID NOT NULL,
    "group_id" UUID,
    "parent_task_id" UUID,
    "assigned_to" UUID,
    "execution_status" VARCHAR(50) NOT NULL DEFAULT 'todo',
    "approval_status" VARCHAR(50),
    "approval_feedback" TEXT,
    "approval_reviewed_by" UUID,
    "approval_reviewed_at" TIMESTAMP(3),
    "created_by" UUID NOT NULL,
    "updated_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unassigned_tasks" (
    "id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "reason" VARCHAR(50) NOT NULL,
    "previous_assignee_id" UUID NOT NULL,
    "reassigned_to" UUID,
    "reassigned_at" TIMESTAMP(3),
    "reassigned_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "unassigned_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_comments" (
    "id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "content" TEXT NOT NULL,
    "parent_comment_id" UUID,
    "is_edited" BOOLEAN NOT NULL DEFAULT false,
    "edited_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_audit_log" (
    "id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "action" VARCHAR(50) NOT NULL,
    "previous_status" VARCHAR(50),
    "new_status" VARCHAR(50),
    "feedback" TEXT,
    "performed_by" UUID NOT NULL,
    "performed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_tasks_owner_id" ON "tasks"("owner_id");

-- CreateIndex
CREATE INDEX "idx_tasks_context" ON "tasks"("context");

-- CreateIndex
CREATE INDEX "idx_tasks_group_id" ON "tasks"("group_id");

-- CreateIndex
CREATE INDEX "idx_tasks_parent_task_id" ON "tasks"("parent_task_id");

-- CreateIndex
CREATE INDEX "idx_tasks_assigned_to" ON "tasks"("assigned_to");

-- CreateIndex
CREATE INDEX "idx_tasks_execution_status" ON "tasks"("execution_status");

-- CreateIndex
CREATE INDEX "idx_tasks_approval_status" ON "tasks"("approval_status");

-- CreateIndex
CREATE INDEX "idx_tasks_created_at" ON "tasks"("created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_tasks_group_status" ON "tasks"("group_id", "execution_status");

-- CreateIndex
CREATE INDEX "idx_tasks_assigned_status" ON "tasks"("assigned_to", "execution_status");

-- CreateIndex
CREATE INDEX "idx_tasks_context_owner" ON "tasks"("context", "owner_id");

-- CreateIndex
CREATE INDEX "idx_unassigned_group_id" ON "unassigned_tasks"("group_id");

-- CreateIndex
CREATE INDEX "idx_unassigned_previous_assignee" ON "unassigned_tasks"("previous_assignee_id");

-- CreateIndex
CREATE INDEX "idx_unassigned_reassigned_to" ON "unassigned_tasks"("reassigned_to");

-- CreateIndex
CREATE INDEX "idx_unassigned_created_at" ON "unassigned_tasks"("created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_task_comments_task_id" ON "task_comments"("task_id");

-- CreateIndex
CREATE INDEX "idx_task_comments_user_id" ON "task_comments"("user_id");

-- CreateIndex
CREATE INDEX "idx_task_comments_parent_id" ON "task_comments"("parent_comment_id");

-- CreateIndex
CREATE INDEX "idx_task_comments_created_at" ON "task_comments"("created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_approval_log_task_id" ON "approval_audit_log"("task_id");

-- CreateIndex
CREATE INDEX "idx_approval_log_performed_by" ON "approval_audit_log"("performed_by");

-- CreateIndex
CREATE INDEX "idx_approval_log_performed_at" ON "approval_audit_log"("performed_at" DESC);

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_task_id_fkey" FOREIGN KEY ("parent_task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unassigned_tasks" ADD CONSTRAINT "unassigned_tasks_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_parent_comment_id_fkey" FOREIGN KEY ("parent_comment_id") REFERENCES "task_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_audit_log" ADD CONSTRAINT "approval_audit_log_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
