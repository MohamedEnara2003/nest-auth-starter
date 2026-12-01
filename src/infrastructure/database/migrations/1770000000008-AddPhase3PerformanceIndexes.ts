import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPhase3PerformanceIndexes1770000000008
  implements MigrationInterface
{
  name = 'AddPhase3PerformanceIndexes1770000000008';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "users_created_at_id_idx" ON "users" ("created_at", "id")',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "user_sessions_revoked_at_idx" ON "user_sessions" ("revoked_at") WHERE "revoked_at" IS NOT NULL',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "user_sessions_absolute_expires_at_idx" ON "user_sessions" ("absolute_expires_at")',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS "user_sessions_absolute_expires_at_idx"',
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS "user_sessions_revoked_at_idx"',
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS "users_created_at_id_idx"',
    );
  }
}
