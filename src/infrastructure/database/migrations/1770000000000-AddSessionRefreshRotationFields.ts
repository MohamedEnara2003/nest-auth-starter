import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSessionRefreshRotationFields1770000000000 implements MigrationInterface {
  name = 'AddSessionRefreshRotationFields1770000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "user_sessions" ADD COLUMN IF NOT EXISTS "refresh_token_locator" text',
    );
    await queryRunner.query(
      'UPDATE "user_sessions" SET "refresh_token_locator" = md5(random()::text || clock_timestamp()::text) WHERE "refresh_token_locator" IS NULL',
    );
    await queryRunner.query(
      'ALTER TABLE "user_sessions" ALTER COLUMN "refresh_token_locator" SET NOT NULL',
    );
    await queryRunner.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS "user_sessions_refresh_locator_uq" ON "user_sessions" ("refresh_token_locator")',
    );
    await queryRunner.query(
      'ALTER TABLE "user_sessions" ADD COLUMN IF NOT EXISTS "previous_pepper_version" smallint',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS "user_sessions_refresh_locator_uq"',
    );
    await queryRunner.query(
      'ALTER TABLE "user_sessions" DROP COLUMN "previous_pepper_version"',
    );
    await queryRunner.query(
      'ALTER TABLE "user_sessions" DROP COLUMN "refresh_token_locator"',
    );
  }
}
