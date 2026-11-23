import { MigrationInterface, QueryRunner } from 'typeorm';

export class DropUnusedAuthColumns1770000000001
  implements MigrationInterface
{
  name = 'DropUnusedAuthColumns1770000000001';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_token_version_nonneg"',
    );
    await queryRunner.query(
      'ALTER TABLE "users" DROP COLUMN IF EXISTS "token_version"',
    );
    await queryRunner.query(
      'ALTER TABLE "user_credentials" DROP CONSTRAINT IF EXISTS "user_credentials_attempts_nonneg"',
    );
    await queryRunner.query(
      'ALTER TABLE "user_credentials" DROP COLUMN IF EXISTS "failed_attempts"',
    );
    await queryRunner.query(
      'ALTER TABLE "user_credentials" DROP COLUMN IF EXISTS "last_failed_at"',
    );
    await queryRunner.query(
      'ALTER TABLE "user_credentials" DROP COLUMN IF EXISTS "locked_until"',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Schema is restored, but values dropped by up cannot be recovered.
    await queryRunner.query(
      'ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "token_version" integer NOT NULL DEFAULT 0',
    );
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'users_token_version_nonneg'
            AND conrelid = '"users"'::regclass
        ) THEN
          ALTER TABLE "users"
            ADD CONSTRAINT "users_token_version_nonneg" CHECK ("token_version" >= 0);
        END IF;
      END $$;
    `);
    await queryRunner.query(
      'ALTER TABLE "user_credentials" ADD COLUMN IF NOT EXISTS "failed_attempts" integer NOT NULL DEFAULT 0',
    );
    await queryRunner.query(
      'ALTER TABLE "user_credentials" ADD COLUMN IF NOT EXISTS "last_failed_at" TIMESTAMP WITH TIME ZONE',
    );
    await queryRunner.query(
      'ALTER TABLE "user_credentials" ADD COLUMN IF NOT EXISTS "locked_until" TIMESTAMP WITH TIME ZONE',
    );
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'user_credentials_attempts_nonneg'
            AND conrelid = '"user_credentials"'::regclass
        ) THEN
          ALTER TABLE "user_credentials"
            ADD CONSTRAINT "user_credentials_attempts_nonneg" CHECK ("failed_attempts" >= 0);
        END IF;
      END $$;
    `);
  }
}
