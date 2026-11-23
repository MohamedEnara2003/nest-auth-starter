import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAuthAuditLogs1770000000006 implements MigrationInterface {
  name = 'AddAuthAuditLogs1770000000006';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "auth_audit_logs" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "event_type" text NOT NULL,
        "outcome" text NOT NULL,
        "severity" text NOT NULL DEFAULT 'info',
        "user_id" uuid,
        "actor_id" uuid,
        "session_id" uuid,
        "request_id" uuid,
        "ip_address" inet,
        "user_agent" text,
        "device_id" text,
        "identifier_hash" bytea,
        "pepper_version" smallint,
        "failure_reason" text,
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        CONSTRAINT "auth_audit_logs_event_type_len" CHECK (length("event_type") BETWEEN 1 AND 64),
        CONSTRAINT "auth_audit_logs_outcome_valid" CHECK ("outcome" IN ('success', 'failure', 'denied')),
        CONSTRAINT "auth_audit_logs_severity_valid" CHECK ("severity" IN ('info', 'warn', 'critical')),
        CONSTRAINT "auth_audit_logs_user_agent_len" CHECK ("user_agent" IS NULL OR char_length("user_agent") <= 512),
        CONSTRAINT "auth_audit_logs_device_id_len" CHECK ("device_id" IS NULL OR length("device_id") <= 128),
        CONSTRAINT "auth_audit_logs_identifier_hash_len" CHECK ("identifier_hash" IS NULL OR octet_length("identifier_hash") = 32),
        CONSTRAINT "auth_audit_logs_identifier_pepper_pair" CHECK (("identifier_hash" IS NULL) = ("pepper_version" IS NULL) AND ("pepper_version" IS NULL OR "pepper_version" >= 1)),
        CONSTRAINT "auth_audit_logs_failure_reason_len" CHECK ("failure_reason" IS NULL OR length("failure_reason") <= 64),
        CONSTRAINT "auth_audit_logs_metadata_valid" CHECK (jsonb_typeof("metadata") = 'object' AND octet_length("metadata"::text) <= 4096),
        CONSTRAINT "PK_auth_audit_logs" PRIMARY KEY ("id")
      )`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "auth_audit_logs_user_created_idx"
        ON "auth_audit_logs" ("user_id", "created_at", "id")
        WHERE "user_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "auth_audit_logs_event_created_idx"
        ON "auth_audit_logs" ("event_type", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "auth_audit_logs_created_at_idx"
        ON "auth_audit_logs" ("created_at", "id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "auth_audit_logs_request_id_idx"
        ON "auth_audit_logs" ("request_id")
        WHERE "request_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "auth_audit_logs_identifier_created_idx"
        ON "auth_audit_logs" ("identifier_hash", "created_at")
        WHERE "identifier_hash" IS NOT NULL`,
    );

    await queryRunner.query(
      `CREATE OR REPLACE FUNCTION "prevent_auth_audit_log_mutation"()
       RETURNS trigger
       LANGUAGE plpgsql
       AS $$
       BEGIN
         IF TG_OP = 'UPDATE' THEN
           RAISE EXCEPTION 'auth_audit_logs rows are immutable and cannot be updated'
             USING ERRCODE = 'restrict_violation';
         END IF;

         IF TG_OP = 'DELETE' THEN
           IF current_setting('app.audit_retention_prune', true) = 'on'
              OR current_setting('app.audit_admin_delete', true) = 'on' THEN
             RETURN OLD;
           END IF;
           RAISE EXCEPTION 'auth_audit_logs rows cannot be deleted outside retention pruning or admin deletion'
             USING ERRCODE = 'restrict_violation';
         END IF;

         IF TG_OP = 'TRUNCATE' THEN
           RAISE EXCEPTION 'auth_audit_logs cannot be truncated'
             USING ERRCODE = 'restrict_violation';
         END IF;

         RETURN NULL;
       END;
       $$`,
    );

    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "auth_audit_logs_immutable_trg" ON "auth_audit_logs"`,
    );
    await queryRunner.query(
      `CREATE TRIGGER "auth_audit_logs_immutable_trg"
        BEFORE UPDATE OR DELETE ON "auth_audit_logs"
        FOR EACH ROW
        EXECUTE FUNCTION "prevent_auth_audit_log_mutation"()`,
    );

    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "auth_audit_logs_no_truncate_trg" ON "auth_audit_logs"`,
    );
    await queryRunner.query(
      `CREATE TRIGGER "auth_audit_logs_no_truncate_trg"
        BEFORE TRUNCATE ON "auth_audit_logs"
        FOR EACH STATEMENT
        EXECUTE FUNCTION "prevent_auth_audit_log_mutation"()`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "auth_audit_logs_no_truncate_trg" ON "auth_audit_logs"`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "auth_audit_logs_immutable_trg" ON "auth_audit_logs"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS "prevent_auth_audit_log_mutation"()`,
    );
    await queryRunner.query('DROP TABLE IF EXISTS "auth_audit_logs"');
  }
}
