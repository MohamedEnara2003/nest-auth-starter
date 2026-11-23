import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialAuthSchema1769999999999 implements MigrationInterface {
  name = 'InitialAuthSchema1769999999999';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const expectedTables = [
      'users',
      'password_reset_tokens',
      'user_credentials',
      'user_oauth_accounts',
      'user_sessions',
    ];
    const existingTables: string[] = [];
    for (const table of expectedTables) {
      if (await queryRunner.hasTable(table)) existingTables.push(table);
    }

    if (existingTables.length === expectedTables.length) return;
    if (existingTables.length > 0) {
      const missingTables = expectedTables.filter(
        (table) => !existingTables.includes(table),
      );
      throw new Error(
        `Initial auth schema is partial; found [${existingTables.join(', ')}] and missing [${missingTables.join(', ')}]. Reconcile the schema before running migrations.`,
      );
    }

    await queryRunner.query(
      `CREATE TABLE "users" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "email" text NOT NULL, "email_verified_at" TIMESTAMP WITH TIME ZONE, "display_name" text, "phone" text, "avatar_url" text, "role" text NOT NULL DEFAULT 'user', "two_factor_enabled" boolean NOT NULL DEFAULT false, "status" text NOT NULL DEFAULT 'active', "locale" text NOT NULL DEFAULT 'en', "token_version" integer NOT NULL DEFAULT '0', "last_login_at" TIMESTAMP WITH TIME ZONE, "signup_ip" inet, "signup_country" text, "signup_region" text, "signup_city" text, "signup_timezone" text, "signup_geo_source" text, "signup_geo_resolved_at" TIMESTAMP WITH TIME ZONE, "deleted_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "users_token_version_nonneg" CHECK ("token_version" >= 0), CONSTRAINT "users_geo_source_valid" CHECK ("signup_geo_source" IN ('geoip-lite', 'maxmind')), CONSTRAINT "users_timezone_length" CHECK ("signup_timezone" IS NULL OR length("signup_timezone") <= 64), CONSTRAINT "users_city_length" CHECK ("signup_city" IS NULL OR length("signup_city") <= 100), CONSTRAINT "users_region_length" CHECK ("signup_region" IS NULL OR length("signup_region") <= 100), CONSTRAINT "users_signup_country_format" CHECK ("signup_country" IS NULL OR "signup_country" ~ '^[A-Z]{2}$'), CONSTRAINT "users_deleted_consistent" CHECK (("status" = 'deleted') = ("deleted_at" IS NOT NULL)), CONSTRAINT "users_locale_valid" CHECK ("locale" IN ('ar', 'en')), CONSTRAINT "users_status_valid" CHECK ("status" IN ('active', 'suspended', 'deleted')), CONSTRAINT "users_role_valid" CHECK ("role" IN ('super_admin', 'admin', 'user')), CONSTRAINT "users_avatar_url_length" CHECK ("avatar_url" IS NULL OR length("avatar_url") <= 2048), CONSTRAINT "users_phone_length" CHECK ("phone" IS NULL OR length("phone") <= 20), CONSTRAINT "users_display_name_length" CHECK ("display_name" IS NULL OR length("display_name") <= 100), CONSTRAINT "users_email_format" CHECK ("email" ~* '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'), CONSTRAINT "users_email_lowercase" CHECK ("email" = lower("email")), CONSTRAINT "users_email_length" CHECK (length("email") <= 320), CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "users_elevated_role_idx" ON "users"  ("role") WHERE "role" <> 'user'`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "users_phone_uq" ON "users"  ("phone") WHERE "phone" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "users_email_uq" ON "users"  ("email") `,
    );
    await queryRunner.query(
      `CREATE TABLE "password_reset_tokens" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "user_id" uuid NOT NULL, "token_hash" bytea NOT NULL, "pepper_version" smallint NOT NULL DEFAULT '1', "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "used_at" TIMESTAMP WITH TIME ZONE, "requested_ip" inet, "redirect_path" text, CONSTRAINT "password_reset_tokens_expiry" CHECK ("expires_at" > "created_at"), CONSTRAINT "password_reset_tokens_redirect_path_safe" CHECK ("redirect_path" IS NULL OR "redirect_path" ~ '^/([^/\\\\].*)?$'), CONSTRAINT "password_reset_tokens_redirect_len" CHECK ("redirect_path" IS NULL OR length("redirect_path") <= 255), CONSTRAINT "password_reset_tokens_pepper_pos" CHECK ("pepper_version" >= 1), CONSTRAINT "password_reset_tokens_hash_len" CHECK (octet_length("token_hash") = 32), CONSTRAINT "PK_d16bebd73e844c48bca50ff8d3d" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "password_reset_tokens_expires_at_idx" ON "password_reset_tokens"  ("expires_at") WHERE "used_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "password_reset_tokens_user_id_idx" ON "password_reset_tokens"  ("user_id") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "password_reset_tokens_user_id_unused_uq" ON "password_reset_tokens"  ("user_id") WHERE "used_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "password_reset_tokens_token_hash_uq" ON "password_reset_tokens"  ("token_hash") `,
    );
    await queryRunner.query(
      `CREATE TABLE "user_credentials" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "user_id" uuid NOT NULL, "password_hash" text NOT NULL, "pepper_version" smallint NOT NULL DEFAULT '1', "password_changed_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "failed_attempts" integer NOT NULL DEFAULT '0', "last_failed_at" TIMESTAMP WITH TIME ZONE, "locked_until" TIMESTAMP WITH TIME ZONE, CONSTRAINT "user_credentials_user_uq" UNIQUE ("user_id"), CONSTRAINT "user_credentials_attempts_nonneg" CHECK ("failed_attempts" >= 0), CONSTRAINT "user_credentials_pepper_pos" CHECK ("pepper_version" >= 1), CONSTRAINT "user_credentials_hash_length" CHECK (length("password_hash") BETWEEN 32 AND 255), CONSTRAINT "PK_5cadc04d03e2d9fe76e1b44eb34" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_oauth_accounts" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "user_id" uuid NOT NULL, "provider" text NOT NULL, "provider_subject" text NOT NULL, "provider_email" text, "last_login_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "user_oauth_accounts_user_provider_uq" UNIQUE ("user_id", "provider"), CONSTRAINT "user_oauth_accounts_provider_subject_uq" UNIQUE ("provider", "provider_subject"), CONSTRAINT "user_oauth_accounts_email_lowercase" CHECK ("provider_email" IS NULL OR "provider_email" = lower("provider_email")), CONSTRAINT "user_oauth_accounts_email_length" CHECK ("provider_email" IS NULL OR length("provider_email") <= 320), CONSTRAINT "user_oauth_accounts_subject_length" CHECK (length("provider_subject") BETWEEN 1 AND 255), CONSTRAINT "user_oauth_accounts_provider_valid" CHECK ("provider" IN ('google')), CONSTRAINT "PK_9458665223e7b768f5e632efe49" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_sessions" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "user_id" uuid NOT NULL, "refresh_token_hash" bytea NOT NULL, "refresh_token_locator" text NOT NULL, "previous_refresh_token_hash" bytea, "pepper_version" smallint NOT NULL DEFAULT '1', "previous_pepper_version" smallint, "rotated_at" TIMESTAMP WITH TIME ZONE, "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "absolute_expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "revoked_at" TIMESTAMP WITH TIME ZONE, "revoke_reason" text, "revoked_by" uuid, "ip_address" inet, "user_agent" text, "device_id" text, "last_used_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "user_sessions_device_length" CHECK ("device_id" IS NULL OR length("device_id") <= 128), CONSTRAINT "user_sessions_user_agent_len" CHECK ("user_agent" IS NULL OR char_length("user_agent") <= 1024), CONSTRAINT "user_sessions_expiry" CHECK ("expires_at" > "created_at" AND "expires_at" <= "absolute_expires_at"), CONSTRAINT "user_sessions_revoked_by_valid" CHECK ("revoked_by" IS NULL OR "revoked_at" IS NOT NULL), CONSTRAINT "user_sessions_revoked_consistent" CHECK (("revoked_at" IS NULL) = ("revoke_reason" IS NULL)), CONSTRAINT "user_sessions_reason_valid" CHECK ("revoke_reason" IN ('logout', 'logout_all', 'password_change', 'password_reset', 'account_suspended', 'account_deleted', 'admin_revoked', 'reuse_detected', 'suspicious_activity', 'max_sessions_exceeded')), CONSTRAINT "user_sessions_rotation_pair" CHECK (("previous_refresh_token_hash" IS NULL) = ("rotated_at" IS NULL)), CONSTRAINT "user_sessions_pepper_pos" CHECK ("pepper_version" >= 1), CONSTRAINT "user_sessions_prev_hash_len" CHECK ("previous_refresh_token_hash" IS NULL OR octet_length("previous_refresh_token_hash") = 32), CONSTRAINT "user_sessions_token_hash_len" CHECK (octet_length("refresh_token_hash") = 32), CONSTRAINT "PK_e93e031a5fed190d4789b6bfd83" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "user_sessions_revoked_by_idx" ON "user_sessions"  ("revoked_by") WHERE "revoked_by" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "user_sessions_expires_at_idx" ON "user_sessions"  ("expires_at") WHERE "revoked_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "user_sessions_user_id_idx" ON "user_sessions"  ("user_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "user_sessions_user_active_created_idx" ON "user_sessions"  ("user_id", "created_at") WHERE "revoked_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "user_sessions_refresh_locator_uq" ON "user_sessions"  ("refresh_token_locator") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "user_sessions_refresh_token_hash_uq" ON "user_sessions"  ("refresh_token_hash") `,
    );
    await queryRunner.query(
      `ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "FK_52ac39dd8a28730c63aeb428c9c" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_credentials" ADD CONSTRAINT "FK_dd0918407944553611bb3eb3ddc" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_oauth_accounts" ADD CONSTRAINT "FK_a093a39110ecd3602d87f0e814b" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_sessions" ADD CONSTRAINT "FK_e9658e959c490b0a634dfc54783" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(): Promise<void> {
    throw new Error(
      'The baseline schema migration is not reversible to protect pre-existing databases.',
    );
  }
}
