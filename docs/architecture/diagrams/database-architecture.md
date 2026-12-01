# Database Architecture Diagram

The schema below is built from the entities and from the migrations in `src/infrastructure/database/migrations/` (`1769999999999` to `1770000000008`). All tables are in the `public` schema. Details are in [06-database-architecture.md](../06-database-architecture.md).

```mermaid
erDiagram
    users ||--o{ user_credentials : "has"
    users ||--o{ password_reset_tokens : "requests"
    users ||--o{ user_sessions : "owns"
    users ||--o| user_totp_credentials : "enrolls"
    users ||--o{ user_recovery_codes : "holds"
    users ||--o{ user_oauth_accounts : "links"
    users ||--o| two_factor_legacy_reset_notices : "notified"

    users {
        uuid id PK
        text email UK
        text phone UK "partial unique, nullable"
        text role "super_admin, admin, user"
        text status "active, suspended, deleted"
        text locale
        timestamptz email_verified_at
        boolean two_factor_enabled
        timestamptz deleted_at
        timestamptz created_at
        timestamptz updated_at
    }
    user_credentials {
        uuid id PK
        uuid user_id FK
        text password_hash "Argon2id"
        smallint pepper_version
        timestamptz password_changed_at
    }
    password_reset_tokens {
        uuid id PK
        uuid user_id FK
        bytea token_hash UK "HMAC"
        smallint pepper_version
        timestamptz expires_at
        timestamptz used_at
    }
    user_sessions {
        uuid id PK
        uuid user_id FK
        text refresh_token_locator UK
        bytea refresh_token_hash UK
        bytea previous_refresh_token_hash
        timestamptz rotated_at
        timestamptz expires_at
        timestamptz absolute_expires_at
        timestamptz revoked_at
        text revoke_reason "CHECK user_sessions_reason_valid"
        timestamptz last_used_at
    }
    user_totp_credentials {
        uuid id PK
        uuid user_id FK "unique"
        bytea encrypted_secret "AES-256-GCM"
        smallint key_version
        bigint last_used_step
    }
    user_recovery_codes {
        uuid id PK
        uuid user_id FK
        bytea code_hash "32 bytes HMAC"
        smallint pepper_version
        timestamptz used_at
    }
    user_oauth_accounts {
        uuid id PK
        uuid user_id FK
        text provider
        text provider_subject
        text provider_email
        timestamptz last_login_at
    }
    auth_audit_logs {
        uuid id PK
        text event_type
        uuid user_id "no FK, survives user deletion"
        uuid actor_id
        uuid session_id
        text outcome "success, failure, denied"
        text severity "info, warn, critical"
        bytea identifier_hash
        jsonb metadata "max 4096 bytes"
        timestamptz created_at
    }
    two_factor_legacy_reset_notices {
        uuid user_id PK "FK users ON DELETE CASCADE, no TypeORM entity"
        timestamptz reset_at
        timestamptz notified_at
    }
```

The column types shown for hash, secret and FK fields are summaries. The authoritative DDL is in the migration files. `auth_audit_logs` has no FK to `users` (no FK constraint exists in `1770000000006-AddAuthAuditLogs.ts`). It is append-only, enforced by the `auth_audit_logs_immutable_trg` and `auth_audit_logs_no_truncate_trg` triggers.
