import { MigrationInterface, QueryRunner } from 'typeorm';

const PREVIOUS_REVOKE_REASONS =
  `'logout', 'logout_all', 'password_change', 'password_reset', 'account_suspended', 'account_deleted', 'admin_revoked', 'reuse_detected', 'suspicious_activity', 'max_sessions_exceeded', 'email_changed', 'two_factor_disabled', 'oauth_unlinked'`;

const NEXT_REVOKE_REASONS = `${PREVIOUS_REVOKE_REASONS}, 'role_changed'`;

export class AddRoleChangedSessionRevokeReason1770000000007
  implements MigrationInterface
{
  name = 'AddRoleChangedSessionRevokeReason1770000000007';

  async up(queryRunner: QueryRunner): Promise<void> {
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
  }
}
