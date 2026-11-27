# Super Admin Initialization Script — Implementation Plan

**Status:** Implemented  
**Scope:** One-off / repeatable operational script; no HTTP endpoint  
**Environment:** NestJS 12, TypeORM + PostgreSQL, TypeScript ESM (`nodenext`)

## 1. Goal and Requirements

Add a command that initializes the configured Super Admin using:

- `SUPER_ADMIN_EMAIL`
- `SUPER_ADMIN_PASS`
- `SUPER_ADMIN_NAME`

The command must be safe to run repeatedly. It must not create another user for an email already in `users`; instead it promotes that user to `super_admin`. A new account and its password credential must be persisted atomically.

### Defined identity and idempotency behavior

Idempotency is scoped to the normalized target email, not to the existence of any Super Admin in the whole database:

1. Normalize the email using trim + lowercase, matching `UsersService.findByNormalizedEmail` and `UsersService.createUser`.
2. If that email already belongs to a `super_admin`, finish successfully without writing.
3. If it belongs to another user, update only that user's role to `super_admin`. Preserve their password credential, display name, email verification state, and account status.
4. If the email is unused, create an active user with the supplied name, assign `super_admin`, mark the bootstrap email verified, and create its password credential.
5. Do not demote or otherwise modify other Super Admin accounts. The existing role model permits multiple elevated users; this command does not enforce a global singleton.

`SUPER_ADMIN_PASS` is used only when creating a new user. In accordance with the promotion requirement, it must **not** silently reset an existing user's password. An existing OAuth-only user remains without a local password.

Marking a newly provisioned email verified is an explicit bootstrap trust decision: operators must only use an email address they control. Existing accounts' verification state is never changed.

## 2. Verified Current Repository State

- `SystemRoleEnum` already defines `SUPER_ADMIN = 'super_admin'` in `src/common/enums/roles.enum.ts`.
- `UserEntity` maps to `users`, defaults new users to `user` and `active`, and has a lowercase-email check plus unique index `users_email_uq`.
- `UserCredentialEntity` maps to `user_credentials`, references a user with `ON DELETE CASCADE`, and uniquely constrains `user_id`.
- `UsersService.findByNormalizedEmail` normalizes email with `trim().toLowerCase()`. `UsersService.createUser` accepts an `EntityManager` and can mark a new user's email verified.
- `HashingService.hash` applies the configured HMAC pepper and Argon2id and returns both `hash` and `pepperVersion`. Do not store a plaintext password or use raw Argon2 outside this shared service.
- `PasswordField`, `EmailField`, and `UserNameField` define the existing validation conventions, including password strength and length limits.
- `TransactionService.runInTransaction` provides the repository transaction boundary. `DatabaseModule` exports it; `CryptoModule` exports `HashingService`.
- `ConfigModule` validates environment configuration and loads `.env.<NODE_ENV>` before `.env`. No `SUPER_ADMIN_*` variables currently exist in `src/config/env.schema.ts`.
- The package currently builds `src/` into `dist/`; it has no Super Admin initialization command.

## 3. Proposed Shape and Module Boundaries

Implement a script entry point and a small script-only Nest module, not a feature module or an HTTP controller. The context must not import `AppModule`; it imports Redis only to fence sessions invalidated by a role promotion.

```mermaid
flowchart TD
  Command["npm run init:super-admin"]
  Entry["dist/scripts/super-admin/initialize-super-admin.js"]
  InitModule["SuperAdminInitializationModule"]
  InitService["SuperAdminInitializer"]
  InitModule --> InitService
  InitModule --> Config["ConfigModule"]
  InitModule --> Common["CommonModule / AppLogger"]
  InitModule --> DB["DatabaseModule / TransactionService"]
  InitModule --> Crypto["CryptoModule / HashingService"]
  InitModule --> Redis["RedisModule / session revocation fences"]
  InitModule --> Entities["TypeORM UserEntity + UserCredentialEntity + UserSessionEntity"]
  InitModule --> SessionWriter["SessionRevocationWriter"]
  Entry --> InitModule
  InitService --> DB
  InitService --> Crypto
  InitService --> Entities
```

Dependencies flow from the script module into shared infrastructure and existing entities. No feature module imports the script, and no new dependency is added from `src/common/` or `src/infrastructure/` into `src/modules/`.

### Proposed files

| File | Change |
|---|---|
| `src/scripts/super-admin/initialize-super-admin.ts` | CLI entry point; create/close application context, run initialization, and return a non-zero process exit status on failure. |
| `src/scripts/super-admin/super-admin-initialization.module.ts` | Small Nest module importing config, common logging, database, crypto, Redis, and the required TypeORM entities. |
| `src/scripts/super-admin/super-admin-initializer.service.ts` | Input validation, idempotent lookup/promotion/creation, atomic session revocation, and safe outcome logging. |
| `src/config/env.schema.ts` | Add optional validation for the three script-only environment variables; normal application startup must not require them. |
| `.env.example` | Document the variable names as commented, empty examples; never add real credentials. |
| `package.json` | Add `init:super-admin` for the compiled script and `init:super-admin:dev` to build before executing it. |
| `src/scripts/super-admin/super-admin-initializer.service.spec.ts` | Focused unit coverage of all branches and failures. |
| `src/config/env.schema.spec.ts` | Cover optional/invalid script configuration. |
| `test/super-admin-initialization.int-spec.ts` | PostgreSQL integration coverage for persisted and repeated runs. |

No migration is expected: the role column and both account tables already exist. Re-confirm this against the current entities/schema before implementation; do not use `synchronize` or silently modify the schema.

## 4. Input Validation and Secret Handling

- Require all three variables for this command and reject missing or blank values before attempting database writes.
- Normalize/validate email and name using the repository's existing conventions and validators.
- Validate the password with the same minimum/maximum length and strength rules used by `PasswordField`; do not trim or otherwise rewrite password bytes.
- Keep all three keys optional to the running application in `env.schema.ts`. Only the command should require them. A regular server start must not require bootstrap credentials.
- Load values through the normal configuration path, and document that operators should inject them through a secret manager or deployment environment rather than command-line arguments.
- Never print the password, password hash, pepper, full environment, or database URL. Log only the outcome (`already_initialized`, `promoted`, or `created`) and a non-sensitive correlation/result identifier if needed.
- Do not add credentials to `.env.test`, committed local environment files, CI logs, or shell history.

## 5. Transaction, Idempotency, and Failure Semantics

### Operation flow

1. Validate configuration and normalize the target email before opening a transaction.
2. Look up the normalized email. If present, enter a transaction, lock/re-read that row, then either no-op if already `super_admin` or update only its role. Do not touch its credential row.
3. If initially absent, compute the password hash with `HashingService` **before** opening the write transaction, avoiding a long-running Argon2 operation while holding database locks.
4. In one `TransactionService.runInTransaction` call:
   - Acquire a transaction-scoped PostgreSQL advisory lock derived from the normalized email. This serializes concurrent executions of this script for the same target.
   - Re-check the email inside the transaction because another invocation or application request may have created it after the first lookup.
   - If now present, promote only its role (or no-op if already elevated); do not apply the supplied name or password to an existing account.
   - Refuse promotion if the existing account is soft-deleted, inactive, or has an unverified email.
   - If still absent, insert a verified, active `UserEntity` with `SystemRoleEnum.SUPER_ADMIN`, then insert its `UserCredentialEntity` with the Argon2 hash and matching `pepperVersion`.
5. Commit both new rows together. On any failure, roll back and exit non-zero; never report success after a failed write.
6. Always close the Nest application context in `finally`, including on validation, database, and hashing errors.

The database's `users_email_uq` index remains the final arbiter against a concurrent signup that does not take the script's advisory lock. If the exact email uniqueness constraint races with creation, roll back and retry the lookup/promotion path once in a fresh transaction; do not swallow other unique violations or database errors. A failed retry must be explicit and non-zero.

When promotion revokes existing database sessions, set `revoked_at` and `revoke_reason = 'admin_revoked'` together to satisfy `user_sessions_revoked_consistent`. Return revoked session IDs from the transaction, then call `SessionRevocationWriter.revokeMany` after commit to set Redis revocation fences and delete active-JTI keys. That writer retries Redis operations and logs failures; a Redis failure does not roll back the committed role/session changes. No cookie, mail, or other side effect is performed. Do not create a nested `runInTransaction` call; pass the active `EntityManager` into all TypeORM operations.

### Failure outcomes

| Failure | Required behavior |
|---|---|
| Missing or invalid environment values | Fail before writes with a concise variable/validation error that does not echo the supplied secret. |
| Hashing failure | No database writes; report failure and exit non-zero. |
| Database or transaction failure | Roll back user and credential together; report failure and exit non-zero. |
| Redis fencing/deletion failure after promotion commit | Keep the committed database revocation, use the shared writer's retries and security/error logs, and do not claim that Redis operations succeeded. |
| Target email is already a Super Admin | Successful no-op; do not create or alter credentials. |
| Exact email uniqueness race | Roll back and perform one fresh lookup/promotion attempt; propagate any subsequent failure. |
| Any other constraint or programming error | Do not convert to success or silently retry; report a safe error and exit non-zero. |

## 6. Security Threat Model

| Threat | Mitigation |
|---|---|
| Unauthorized privilege assignment | Treat this command as a deployment/operator-only operation; do not expose an HTTP endpoint. Restrict command execution and environment-secret access. |
| Secret leakage | Read credentials only from environment configuration; never log arguments, password, hash, pepper, or full config. |
| Duplicate accounts on repeated/concurrent runs | Normalize email, re-check under a transaction-scoped advisory lock, and rely on the unique `users_email_uq` constraint with a narrowly scoped retry. |
| Partial provisioning (user without password or password without user) | Insert user and credential in one transaction; rollback both on failure. |
| Existing user's password or profile being overwritten | Existing-email path changes only `role`; `SUPER_ADMIN_PASS` and `SUPER_ADMIN_NAME` are only used for a newly created account. |
| Old sessions remaining usable after role promotion | Revoke active database sessions with a consistent reason in the promotion transaction; write Redis revocation fences and delete active-JTI keys after commit. |
| Unverified bootstrap identity | Newly provisioned email is marked verified because this is an explicit operator bootstrap; document that the operator must control the configured mailbox. Existing verification state is preserved. |
| Database outage / unexpected schema | Fail closed with non-zero exit; do not use schema synchronization, defaults that masquerade as success, or fallback credentials. |
| Log/PII exposure | Log only action outcome; avoid raw email/password/hash in logs. |

## 7. Staged Implementation and Acceptance Criteria

### Stage 1 — Configuration and command shell

- Add optional Zod schema fields and safe examples; regular server startup remains valid without them.
- Add the compiled command and minimal context lifecycle.
- Acceptance: `env.schema.spec.ts` verifies missing bootstrap variables are accepted for normal application startup and malformed supplied values are rejected; command exits non-zero when any required value is missing; context closes on success and failure.

### Stage 2 — Idempotent provisioning service

- Implement normalization, validation, password hashing, serialized lookup, promotion, and atomic creation.
- Acceptance unit cases:
  - Existing `super_admin` produces a no-op and no new credential.
  - Existing active, verified user is promoted; other profile/status/verification/credential values remain unchanged, and sessions are revoked with a consistent reason.
  - Missing user creates one active, verified `super_admin` and one correctly pepper-versioned credential.
  - Hash/transaction failures propagate without success-shaped results.
  - A second run creates no duplicate; simultaneous same-email runs remain safe.

### Stage 3 — PostgreSQL integration and operator verification

- Run integration cases against the repository's dedicated integration PostgreSQL database (`vitest.config.integration.ts` uses non-parallel test setup); never target a developer or production database from tests.
- Acceptance: persisted account and credential fields are correct; concurrent/repeated execution leaves one user and one credential; promotion does not reset an existing credential and revokes sessions; an invalid credential insert rolls back the new user.
- Run the command manually only against an explicitly selected non-production database with disposable test credentials before production use.

### Verification commands

```bash
npm run build
npm run lint
npm test -- src/config/env.schema.spec.ts src/scripts/super-admin/super-admin-initializer.service.spec.ts
npm run test:integration -- test/super-admin-initialization.int-spec.ts
```

No migration round-trip or OpenAPI export is required because the plan changes neither database schema nor HTTP contracts. Confirm schema compatibility against the existing user and credential tables during implementation.

## 8. Out of Scope

- Admin CRUD endpoints, UI, or changes to `RolesGuard` / `AdminController`.
- Resetting passwords or changing names for an existing email.
- Demoting or deleting other elevated accounts, or enforcing one global Super Admin.
- Password reset email, session issuance, cookie creation, OAuth, or automatic login.
- Database schema changes, migrations, or runtime application startup requiring bootstrap variables.
