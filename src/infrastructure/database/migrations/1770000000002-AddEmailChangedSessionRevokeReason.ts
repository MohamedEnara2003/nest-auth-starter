import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEmailChangedSessionRevokeReason1770000000002
  implements MigrationInterface
{
  name = 'AddEmailChangedSessionRevokeReason1770000000002';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "user_sessions" DROP CONSTRAINT IF EXISTS "user_sessions_reason_valid"',
    );
    await queryRunner.query(
      `ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_reason_valid" CHECK ("revoke_reason" IN ('logout', 'logout_all', 'password_change', 'password_reset', 'account_suspended', 'account_deleted', 'admin_revoked', 'reuse_detected', 'suspicious_activity', 'max_sessions_exceeded', 'email_changed'))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "user_sessions" DROP CONSTRAINT IF EXISTS "user_sessions_reason_valid"',
    );
    await queryRunner.query(
      `ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_reason_valid" CHECK ("revoke_reason" IN ('logout', 'logout_all', 'password_change', 'password_reset', 'account_suspended', 'account_deleted', 'admin_revoked', 'reuse_detected', 'suspicious_activity', 'max_sessions_exceeded'))`,
    );
  }
}
