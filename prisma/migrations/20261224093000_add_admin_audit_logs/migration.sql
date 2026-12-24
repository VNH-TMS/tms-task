-- Additive zero-downtime migration: create admin_audit_logs table for tms-admin actions
CREATE TABLE IF NOT EXISTS "admin_audit_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "actor_id" VARCHAR(100) NOT NULL,
  "actor_username" VARCHAR(255) NOT NULL,
  "action" VARCHAR(80) NOT NULL,
  "target_type" VARCHAR(50) NOT NULL,
  "target_id" VARCHAR(100),
  "target_label" VARCHAR(255),
  "details" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "idx_admin_audit_action" ON "admin_audit_logs"("action");
CREATE INDEX IF NOT EXISTS "idx_admin_audit_target_type" ON "admin_audit_logs"("target_type");
CREATE INDEX IF NOT EXISTS "idx_admin_audit_created_at" ON "admin_audit_logs"("created_at" DESC);
