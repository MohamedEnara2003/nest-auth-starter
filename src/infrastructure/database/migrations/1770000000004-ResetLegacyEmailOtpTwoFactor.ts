import { MigrationInterface, QueryRunner } from 'typeorm';

export class ResetLegacyEmailOtpTwoFactor1770000000004
  implements MigrationInterface
{
  name = 'ResetLegacyEmailOtpTwoFactor1770000000004';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "two_factor_legacy_reset_notices" (
        "user_id" uuid PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
        "reset_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "notified_at" TIMESTAMP WITH TIME ZONE
      )`,
    );

    await queryRunner.query(
      `WITH reset AS (
        UPDATE "users" u
        SET    "two_factor_enabled" = false,
               "updated_at" = now()
        WHERE  u."two_factor_enabled" = true
          AND  NOT EXISTS (
                 SELECT 1 FROM "user_totp_credentials" c WHERE c."user_id" = u."id"
               )
        RETURNING u."id"
      )
      INSERT INTO "two_factor_legacy_reset_notices" ("user_id")
      SELECT "id" FROM reset
      ON CONFLICT ("user_id") DO NOTHING`,
    );
  }

  async down(): Promise<void> {
    throw new Error(
      'ResetLegacyEmailOtpTwoFactor migration is irreversible: previous legacy two_factor_enabled values were intentionally discarded.',
    );
  }
}
