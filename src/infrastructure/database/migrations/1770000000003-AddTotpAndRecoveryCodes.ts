import { MigrationInterface, QueryRunner } from 'typeorm';

const PREVIOUS_REVOKE_REASONS =
  `'logout', 'logout_all', 'password_change', 'password_reset', 'account_suspended', 'account_deleted', 'admin_revoked', 'reuse_detected', 'suspicious_activity', 'max_sessions_exceeded', 'email_changed'`;

const NEXT_REVOKE_REASONS = `${PREVIOUS_REVOKE_REASONS}, 'two_factor_disabled'`;

export class AddTotpAndRecoveryCodes1770000000003
  implements MigrationInterface
{
  name = 'AddTotpAndRecoveryCodes1770000000003';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "user_totp_credentials" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "user_id" uuid NOT NULL,
        "encrypted_secret" bytea NOT NULL,
        "key_version" smallint NOT NULL DEFAULT '1',
        "last_used_step" bigint,
        CONSTRAINT "user_totp_credentials_user_uq" UNIQUE ("user_id"),
        CONSTRAINT "user_totp_credentials_secret_len" CHECK (octet_length("encrypted_secret") BETWEEN 44 AND 256),
        CONSTRAINT "user_totp_credentials_key_ver_pos" CHECK ("key_version" >= 1),
        CONSTRAINT "user_totp_credentials_step_nonneg" CHECK ("last_used_step" IS NULL OR "last_used_step" >= 0),
        CONSTRAINT "PK_user_totp_credentials" PRIMARY KEY ("id"),
        CONSTRAINT "FK_70fbfa2759b2c986be893d76576" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )`,
    );

    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "user_recovery_codes" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "user_id" uuid NOT NULL,
        "code_hash" bytea NOT NULL,
        "pepper_version" smallint NOT NULL DEFAULT '1',
        "used_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "user_recovery_codes_user_code_uq" UNIQUE ("user_id", "code_hash"),
        CONSTRAINT "user_recovery_codes_hash_len" CHECK (octet_length("code_hash") = 32),
        CONSTRAINT "user_recovery_codes_pepper_pos" CHECK ("pepper_version" >= 1),
        CONSTRAINT "PK_user_recovery_codes" PRIMARY KEY ("id"),
        CONSTRAINT "FK_f659216e26d0ef1238379cbf40c" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "user_recovery_codes_user_unused_idx" ON "user_recovery_codes" ("user_id") WHERE "used_at" IS NULL`,
    );

    await queryRunner.query(
      'ALTER TABLE "user_sessions" DROP CONSTRAINT IF EXISTS "user_sessions_reason_valid"',
    );
    await queryRunner.query(
      `ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_reason_valid" CHECK ("revoke_reason" IN (${NEXT_REVOKE_REASONS}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "user_sessions" DROP CONSTRAINT IF EXISTS "user_sessions_reason_valid"',
    );
    await queryRunner.query(
      `ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_reason_valid" CHECK ("revoke_reason" IN (${PREVIOUS_REVOKE_REASONS}))`,
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS "user_recovery_codes_user_unused_idx"',
    );
    await queryRunner.query('DROP TABLE IF EXISTS "user_recovery_codes"');
    await queryRunner.query('DROP TABLE IF EXISTS "user_totp_credentials"');
  }
}
