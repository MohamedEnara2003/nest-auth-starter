# Phase 4 — Service and Data Ownership Decomposition

**Status:** Complete
**Depends on:** Phase 1 (constants/types), Phase 3 (module ownership)
**Findings:** SVC-01 (full), SVC-02, SVC-03, INF-04, INF-05, SEC-03, DB-01, DB-02, DB-03
**Delivery:** Completed in the four bounded steps; behavior and migration checks passed.

## 1. Phase Objective

Break the two oversized services along use-case boundaries without changing external behavior, give session maintenance and revocation-fence writing clear owners, align queue/logging/mail seams, and resolve only verified persistence issues.

This is the highest-risk phase. It must be behavior-preserving: no endpoint changes, no transaction-boundary changes, no new product behavior.

## 2. Scope

### In scope

- `src/modules/auth/auth.service.ts` — split into `SignupService`, `LoginService`, `RefreshService`, `AuthSessionIssuer`; `AuthService` becomes a façade with the same public methods.
- `src/modules/auth/auth.module.ts` — provider wiring for the new services.
- `src/modules/sessions/sessions.service.ts` — extract `SessionMaintenanceService` and `SessionRevocationWriter`; delegate.
- `src/modules/sessions/sessions.module.ts` — provider wiring.
- `src/infrastructure/queue/queue.constants.ts`, `queue.config.ts`, `src/infrastructure/queue/base/base.processor.ts`, `src/infrastructure/mail/types/mail.types.ts`, `mail.processor.ts` — one job-options source and per-job expiry.
- `src/common/logger/logger.service.ts`, `logger.module.ts` — transient scope, redaction, lifecycle, `mailEvent`.
- `src/infrastructure/mail/providers/console-mail.provider.ts` — production guard.
- Entities and migrations for DB-01; baseline migration guard for DB-02; unused injections for DB-03.
- Specs for all of the above.

### Out of scope

- Endpoint implementation — deferred product work.
- Any change to refresh rotation, reuse detection, the revocation fence order, or compensation semantics.
- Dropping `two_factor_enabled`, `phone`, or `avatar_url`; they are reserved starter fields and are not dead-code cleanup.
- Rewriting mail templates or provider selection.

## 3. Identified Issues

### SVC-01 — `AuthService` is a 17-dependency God service

- **Severity:** High
- **Location:** `src/modules/auth/auth.service.ts` — 864 lines; constructor 69-89; public methods `signupStart` (97), `signupVerify` (137), `signupComplete` (189), `login` (352), `refresh` (519), `logout` (700); private `createSessionWithTokens` (712), `compensateSession` (761), `verifyLoginPassword` (776, removed in Phase 1), `parseDurationSeconds` (842); `expiresInSeconds` literals at 327/515/696 (Phase 0).
- **Problem:** One class owns five use cases, two persistence repositories it never calls (`passwordResetTokenRepo`, `userOAuthAccountRepo`), Argon2 rehash policy, session issuance, Redis compensation, cookie writes, and duration parsing. Every unit test constructs the full dependency graph.
- **Technical reasoning:** The class has at least four independent reasons to change (signup policy, login policy, token rotation, session issuance), and its dependency list is a superset of each flow's needs. The compensation logic is the most delicate code in the project and is currently reachable only through a 17-argument constructor, which discourages direct testing.
- **Recommended solution:** Split by **use case**, not by layer:

| Service | Owns | Deps (approx.) |
|---|---|---|
| `SignupService` | `signupStart`, `signupVerify`, `signupResend`, `signupComplete` | Otp, Cache, Pepper, Transaction, Users, Cookie, Mail, Logger, `AuthSessionIssuer` |
| `LoginService` | `login`, lock/dummy-verify/rehash policy | Users, CredentialRepo, Hashing, Pepper, LoginAttempts, Logger, `AuthSessionIssuer` |
| `RefreshService` | `refresh`, `logout` | Cookie, Sessions, Users, Pepper, Jwt, AuthState, Logger |
| `AuthSessionIssuer` | `createSessionWithin(em, user, deviceInfo)`, `finalize(result, reply)`, `activate(sessionId, accessToken)` | Sessions, Jwt, AuthState, Cookie, Logger |
| `AuthService` | façade: delegates one method per public use case | the four services |

`createSessionWithin` runs inside the caller's transaction (signup also creates the user there); `finalize` writes the active JTI and sets the cookie, with compensation; `activate` is the shared subset used by refresh. `RefreshService` keeps its own recovery (`restoreRefreshToken`, `deleteActive`) because its failure path is genuinely different.

### SVC-02 — `SessionsService` owns cron jobs and maintenance loops

- **Severity:** Medium
- **Location:** `src/modules/sessions/sessions.service.ts` — `reconcileAuthState` (244), `cleanupExpiredSessions` (265), `@Cron` handlers (293, 306), `revokeAuthStatesInBatches` (319), `revokeAuthStateWithRetry` (330), `deleteAuthStateWithRetry` (359).
- **Problem:** A persistence/rotation service also schedules work, runs batch reconciliation, retries Redis fences with sleeps, and logs security events. `@Cron` methods rethrow after logging, so Nest logs the failure a second time.
- **Technical reasoning:** Scheduling is a delivery concern; fence-writing is an auth-state concern; session persistence is a data concern. Mixing them means a unit test of rotation must tolerate timers, and a change to reconciliation can break login.
- **Recommended solution:**
  - `SessionRevocationWriter` (new, `modules/sessions/services/`): `markRevokedWithRetry(sessionId)`, `deleteActiveWithRetry(sessionId)`, `revokeMany(sessionIds)` — moves the three private helpers verbatim.
  - `SessionMaintenanceService` (new): `reconcileAuthState`, `cleanupExpiredSessions`, and the two `@Cron` methods; logs and **does not rethrow** (a scheduled job must not produce duplicate error logs).
  - `SessionsService`: keeps `createSession`, `findByRefreshLocator`, rotation, restore, `revokeSession*`, `enforceActiveSessionLimit*`, and delegates fence writes to the writer.
  - `SessionsModule` provides all three; only `SessionsService` is exported.

### SVC-03 — Post-commit auth-state finalization is duplicated three times

- **Severity:** Medium
- **Location:** `auth.service.ts` — signup finalization (`databaseCommitted = true` at 290, `setActiveJtiUnlessRevoked` at 297, compensation at 296), login finalization (`setActiveJtiUnlessRevoked` at 475, compensation in the catch), refresh finalization (`setActiveJtiUnlessRevoked` at 636, restore/rollback at 636-699).
- **Problem:** The same three-step sequence — write active JTI, compensate or restore on failure, set the refresh cookie — is written three times with slightly different rollback.
- **Technical reasoning:** This is the security-critical cross-store saga. Three copies mean three chances to get the ordering wrong, and a future change (for example, adding a Postgres audit row) must be applied three times.
- **Recommended solution:** `AuthSessionIssuer.finalize()` implements the new-session path (signup/login) with `compensateSession`; `AuthSessionIssuer.activate()` implements the shared "write JTI unless revoked" step. On any finalization failure, compensate the session; map only `RedisUnavailableError` to `503`, and rethrow unexpected non-Redis errors unchanged. A cookie/finalization failure also compensates without masking the original error. `RefreshService` owns its restore-on-failure branch, which is inherently refresh-specific. Before splitting, add characterization tests for concurrent login session-limit eviction (`MAX_ACTIVE_SESSIONS`) and concurrent refresh rotation races, as well as success, Redis unavailable, refused active state, and cookie-write failure.

### INF-04 — Queue job defaults are defined in three conflicting places

- **Severity:** Medium
- **Location:** `src/infrastructure/queue/queue.config.ts:9-40` (root `attempts: 3`, backoff `2000`; mail `attempts`/`backoff` from config, `removeOnComplete: true`, `removeOnFail: { age: 3600 }`); `src/infrastructure/queue/queue.constants.ts:17-22` (`DEFAULT_JOB_OPTIONS`: attempts 3, backoff 1000, `removeOnComplete: { age: 3600, count: 1000 }`, `removeOnFail: { age: 86400 }`); `src/infrastructure/mail/types/mail.types.ts:53` (`MAIL_JOB_MAX_AGE_MS = 10 min`).
- **Problem:** Four different policies coexist: root backoff 2 s, default backoff 1 s, mail backoff 500 ms; mail removes completed jobs immediately while the default keeps them for an hour; and the mail job max age (10 min) exceeds the OTP lifetime (5 min), so an expired code can still be emailed.
- **Technical reasoning:** Which policy applies depends on which code path created the job, not on the queue. `MAIL_JOB_MAX_AGE_MS` is passed to `BaseProcessor` once for the whole mail queue, so it also drops account-exists mail after 10 minutes — a blunt instrument that happens to be safe but is undocumented.
- **Recommended solution:** Keep `DEFAULT_JOB_OPTIONS` in `queue.constants.ts` as the single base. `createBullRootConfig` uses it; `resolveJobOptions(name, config)` spreads it and overrides only documented per-queue fields. Delete the inline root `attempts`/`backoff` and duplicate mail constants. Apply expiry per mail job type: OTP-bearing jobs use validated `OTP_EXPIRATION_TIME`; unrelated notifications retain their existing general mail lifetime. Do not apply the OTP TTL to the entire mail processor or queue.

### INF-05 — Logger redaction misses strings, the stream leaks, and context is dropped

- **Severity:** Medium
- **Location:** `src/common/logger/logger.service.ts` — `redact` returns strings unchanged (62-64); `@Injectable({ scope: Scope.TRANSIENT })` (82) but provided via `useFactory` (`logger.module.ts`); `setContext` is a no-op (105); `createWriteStream` (99) is never closed; `mailEvent` (190) has no callers.
- **Problem:** Secrets embedded in a message string pass through untouched (`logger.log(\`Bearer ${token}\`)`). Because the provider is a factory singleton, the transient annotation is ignored and `setContext` cannot work safely; implementing it naively would make every module share the last context. A production file stream is opened and never closed, and with a corrected transient scope every consumer would open its own stream.
- **Technical reasoning:** Key-based redaction only protects structured context. The dangerous cases are string concatenation and error messages that echo headers. The lifecycle bug is a resource leak; the context bug defeats Nest's per-module logging.
- **Recommended solution:**
  - Redact string payloads for a small, documented set of patterns: `Bearer <token>`, `token=...`, `password=...`, and JWT-shaped strings (`eyJ...` with two dots). Do not attempt general DLP.
  - Provide the logger with `useClass: AppLogger` so `Scope.TRANSIENT` applies, and implement `setContext` (make `context` mutable, not `readonly`).
  - Remove the file sink; containers already collect stdout. If a file is mandatory, move it to a single `LogFileWriter` provider implementing `OnModuleDestroy` and inject it. Do not open one stream per transient logger.
  - Wire `mailEvent` from `MailService` (enqueue/sent) and `MailProcessor` (permanent failure) instead of deleting it.

### SEC-03 — Console mail provider writes OTP-bearing HTML into logs

- **Severity:** Medium
- **Location:** `src/infrastructure/mail/providers/console-mail.provider.ts:18-26`.
- **Problem:** `sendEmail` logs the full HTML body, including the OTP, at `log`/`info` level. The schema forbids `MAIL_PROVIDER=console` in production (`NODE_ENV=production` requires `smtp`), but the guard is configuration-only: a misconfigured non-production-flagged production deployment would leak codes into logs.
- **Technical reasoning:** Defense in depth: the provider should refuse to exist in production regardless of how it was selected, and the body should not be emitted at the default level.
- **Recommended solution:** In the constructor, throw if `NODE_ENV === 'production'`. Log only a sanitized metadata summary. Never log the rendered HTML or OTP at `info`, `debug`, or any other level; use Mailpit to inspect rendered email.

### DB-01 — Entity/table columns exist but are never used

- **Severity:** Medium
- **Location and proof (zero reads/writes outside the entity and migration):**

| Column | Entity | Classification | Recommended action |
|---|---|---|---|
| `users.token_version` (`tokenVersion`, entity:91) | `UserEntity` | Dead | Drop in a migration; global invalidation is not implemented |
| `user_credentials.failed_attempts` (35) | `UserCredentialEntity` | Dead; duplicates Redis `LoginAttemptService` | Drop |
| `user_credentials.last_failed_at` (38) | `UserCredentialEntity` | Dead | Drop |
| `user_credentials.locked_until` (41) | `UserCredentialEntity` | Dead and misleading (lockout is Redis) | Drop |
| `user_sessions.revoked_by` (108) | `UserSessionEntity` | Declared, never written | Wire: pass the acting user id in `revokeSession*`; logout/admin revocations become auditable |
| `user_sessions.last_used_at` (120) | `UserSessionEntity` | Declared, never written | Wire: update on successful refresh; useful session audit data |
| `users.two_factor_enabled`, `users.phone`, `users.avatar_url` | `UserEntity` | Reserved starter fields | Keep; feature use or removal requires a separate product/schema decision |

- **Problem:** Two sources of truth for brute-force state, an unimplemented global-invalidation column, and audit columns that are always `NULL`. The `user_sessions_revoked_by_idx` partial index indexes a column that is never populated.
- **Technical reasoning:** A `locked_until` column that is always `NULL` is worse than no column: an operator or a future developer will read it as authoritative. `revoked_by` and `last_used_at` are audit fields that support session lifecycle visibility.
- **Recommended solution:** Wire `revokedBy` and `lastUsedAt`. Drop only columns proven genuinely dead and not reserved for planned starter use. Any migration that drops data is irreversible for that data: document that rollback can recreate empty columns but cannot restore dropped values, and require a backup/release note. Keep the `user_sessions_revoked_by_idx` index once `revokedBy` is written.

### DB-02 — Baseline migration silently skips when `users` already exists

- **Severity:** Medium
- **Location:** `src/infrastructure/database/migrations/1769999999999-InitialAuthSchema.ts:7` — `if (await queryRunner.hasTable('users')) return;`
- **Problem:** On a database that already has a `users` table but lacks `user_sessions`, `user_credentials`, `password_reset_tokens`, or `user_oauth_accounts`, the migration records success and leaves the schema unusable. The TypeORM migrations table then reports the baseline as applied.
- **Technical reasoning:** "Idempotent" must mean "converges to the full schema", not "skips everything if one table exists". This is exactly the scenario when the starter is adopted by an existing app, which is its stated purpose.
- **Recommended solution:** Change the baseline guard to check **all five** tables. If all exist, return (existing installs stay untouched). If none exist, create. If some exist, throw a descriptive error listing the missing tables and instruct the operator to reconcile manually — do not attempt partial DDL. Because the baseline may already be recorded as applied, add a schema-integrity check that verifies every expected table and fails loudly. Test both a database where all tables already exist and a partial schema; the existing full-schema test must remain.

### DB-03 — Persistence for reset tokens and OAuth accounts is wired but unused

- **Severity:** Medium
- **Location:** `src/modules/auth/auth.service.ts:82-83` — `passwordResetTokenRepo` and `userOAuthAccountRepo` injected; tables `password_reset_tokens` and `user_oauth_accounts` exist in the baseline migration; repositories and entities exist.
- **Problem:** Two of the seventeen constructor dependencies are never read. The tables are legitimate storage for deferred password-reset and OAuth product features, but the injections make the service look like it owns them.
- **Technical reasoning:** Injectable-but-unused dependencies inflate the test surface and imply behavior that does not exist. Keep the tables and entities as existing starter schema; remove the injections from this service.
- **Recommended solution:** Remove both injections and their imports from `AuthService`; keep the entities and repositories (and their `TypeOrmModule.forFeature` registrations). If product work later implements these features, their dedicated services own their persistence.

## 4. Proposed Changes

1. **SVC-01/SVC-03:** before extraction, characterize signup/login/refresh success and failure, concurrent `MAX_ACTIVE_SESSIONS` login eviction, and concurrent refresh-rotation races. Introduce `AuthSessionIssuer`; extract `LoginService`; extract `SignupService`; extract `RefreshService`; reduce `AuthService` to a façade. One service per pull request.
2. **SVC-02:** add `SessionRevocationWriter`; move the retry helpers; add `SessionMaintenanceService` with both crons; delegate from `SessionsService`; stop rethrowing in cron handlers.
3. **INF-04:** one base `DEFAULT_JOB_OPTIONS`; per-queue overrides; per-job-type expiry with OTP jobs using `OTP_EXPIRATION_TIME` and unrelated notifications retaining their existing lifetime.
4. **INF-05:** transient logger via `useClass`; `setContext`; string redaction; remove the file sink (or move it to a singleton writer); wire `mailEvent`.
5. **SEC-03:** production assertion + metadata-only logging at all levels.
6. **DB-01:** one drop migration + wire `revokedBy`/`lastUsedAt`.
7. **DB-02:** harden the baseline guard + schema-integrity check + test.
8. **DB-03:** drop the two unused injections.

## 5. Before & After Examples

### SVC-01 — façade instead of God service

Before (`auth.controller.ts` depends on one class with 17 deps):

```ts
constructor(private readonly authService: AuthService) {}

@Post('login')
login(...) { return this.authService.login(dto, agentInfo, reply); }
```

After (controller unchanged; `AuthService` is now thin):

```ts
@Injectable()
export class AuthService {
  constructor(
    private readonly signup: SignupService,
    private readonly loginService: LoginService,
    private readonly refreshService: RefreshService,
  ) {}

  signupStart(email: string) { return this.signup.start(email); }
  signupVerify(...args: Parameters<SignupService['verify']>) {
    return this.signup.verify(...args);
  }
  signupComplete(...args: Parameters<SignupService['complete']>) {
    return this.signup.complete(...args);
  }
  login(...args: Parameters<LoginService['login']>) {
    return this.loginService.login(...args);
  }
  refresh(reply: FastifyReply) { return this.refreshService.refresh(reply); }
  logout(sessionId: string, reply: FastifyReply) {
    return this.refreshService.logout(sessionId, reply);
  }
}
```

### SVC-01/SVC-03 — shared session issuance

Before (repeated in signup and login):

```ts
const result = await this.transactionService.runInTransaction(async (em) => {
  const created = await this.createSessionWithTokens(/* 7 args */);
  await this.usersService.recordLogin(user.id, em);
  return created;
});
const activeStateWritten = await this.authState.setActiveJtiUnlessRevoked(
  result.sessionId,
  result.accessToken.jti,
  Math.floor((result.accessToken.expiresAt.getTime() - Date.now()) / 1000),
);
if (!activeStateWritten) {
  await this.compensateSession(result.sessionId);
  throw AppException.serviceUnavailable();
}
this.cookieService.setRefreshToken(reply, `${locator}.${secret}`, result.sessionExpiresAt);
```

After (`AuthSessionIssuer`):

```ts
async createSessionWithin(
  em: EntityManager,
  user: { id: string; role: SystemRoleEnum },
  deviceInfo: IDeviceInfo,
): Promise<IssuedSession> { /* create session row + access token */ }

async finalize(issued: IssuedSession, reply: FastifyReply): Promise<void> {
  let written: boolean;
  try {
    written = await this.authState.setActiveJtiUnlessRevoked(
      issued.sessionId,
      issued.accessToken.jti,
      Math.floor((issued.accessToken.expiresAt.getTime() - Date.now()) / 1000),
    );
  } catch (error) {
    await this.compensatePreservingError(issued.sessionId, error);
    if (error instanceof RedisUnavailableError) {
      throw AppException.serviceUnavailable();
    }
    throw error;
  }
  if (!written) {
    await this.compensate(issued.sessionId);
    throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
  }
  try {
    this.cookieService.setRefreshToken(
      reply,
      issued.refreshCookieValue,
      issued.sessionExpiresAt,
    );
  } catch (error) {
    await this.compensatePreservingError(issued.sessionId, error);
    throw error;
  }
}
```

`compensatePreservingError` must not replace the original finalization error if the compensating cleanup also fails; it must report the cleanup failure through the established structured logger.

Callers keep their own transaction because signup creates the user inside it:

```ts
const issued = await this.transactionService.runInTransaction(async (em) => {
  const user = await this.usersService.createUser(params, em);
  await this.userCredentialRepo.createCredential({ /* ... */ }, em);
  return this.issuer.createSessionWithin(em, user, deviceInfo);
});
await this.issuer.finalize(issued, reply);
```

### SVC-02 — maintenance ownership

Before (`sessions.service.ts`):

```ts
@Cron(CronExpression.EVERY_5_MINUTES)
async scheduledAuthStateReconciliation(): Promise<void> {
  try {
    await this.reconcileAuthState();
  } catch (error) {
    this.logger.error('Session auth-state reconciliation failed', /* ... */);
    throw error;
  }
}
```

After (`SessionMaintenanceService`):

```ts
@Cron(CronExpression.EVERY_5_MINUTES)
async scheduledAuthStateReconciliation(): Promise<void> {
  try {
    await this.reconcileAuthState();
  } catch (error) {
    this.logger.error('Session auth-state reconciliation failed', /* ... */);
    // Scheduled work is already logged; do not rethrow into the scheduler.
  }
}
```

### INF-04 — one job-options source

Before:

```ts
// queue.config.ts
defaultJobOptions: {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2_000 },
},

// queue.constants.ts
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 },
  removeOnComplete: { age: 60 * 60, count: 1000 },
  removeOnFail: { age: 24 * 60 * 60 },
};
```

After:

```ts
// queue.constants.ts
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2_000 },
  removeOnComplete: { age: 60 * 60, count: 1000 },
  removeOnFail: { age: 24 * 60 * 60 },
};

// queue.config.ts
export const createBullRootConfig = (config: ConfigService): BullRootModuleOptions => ({
  prefix: REDIS_PREFIXES.QUEUE,
  connection: { /* ... */ },
  defaultJobOptions: DEFAULT_JOB_OPTIONS,
});

export const resolveJobOptions = (name: QueueName, config: ConfigService): JobsOptions => {
  if (name === QUEUE_NAMES.MAIL) {
    return {
      ...DEFAULT_JOB_OPTIONS,
      attempts: config.getOrThrow<number>('MAIL_RETRY_ATTEMPTS'),
      backoff: {
        type: 'exponential',
        delay: config.getOrThrow<number>('MAIL_RETRY_BACKOFF_MS'),
      },
      // Do not retain completed mail payloads.
      removeOnComplete: true,
      removeOnFail: { age: 60 * 60 },
    };
  }
  return DEFAULT_JOB_OPTIONS;
};
```

Allow `BaseProcessor` to resolve an optional maximum age from the job, retaining its current fixed-age behavior for existing processors. `MailProcessor` supplies the per-job policy:

```ts
super(config, logger, (job) =>
  job.name === MailJobName.SEND_OTP
    ? config.getOrThrow<number>('OTP_EXPIRATION_TIME') * 1000
    : MAIL_JOB_MAX_AGE_MS,
);
```

`SEND_ACCOUNT_EXISTS` and other non-OTP notifications retain `MAIL_JOB_MAX_AGE_MS`; only `SEND_OTP` uses the OTP expiration setting.

### INF-05 — transient logger and string redaction

Before (`logger.module.ts`):

```ts
providers: [{ provide: AppLogger, useFactory: () => new AppLogger() }],
```

After:

```ts
providers: [AppLogger], // @Injectable({ scope: Scope.TRANSIENT }) now applies
```

Before (`logger.service.ts`):

```ts
if (typeof obj === 'string') {
  return obj;
}
```

After:

```ts
const REDACTED_STRING_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***REDACTED***'],
  [/\b(token|password|secret|cookie)=([^\s&]+)/gi, '$1=***REDACTED***'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '***REDACTED***'],
];

function redactString(value: string): string {
  return REDACTED_STRING_PATTERNS.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    value,
  );
}
```

### SEC-03 — console provider guard

Before:

```ts
this.logger.log(
  ['[Development email captured]', `To: ${to.email}`, /* ... */, htmlContent].join('\n'),
);
```

After:

```ts
constructor(private readonly logger: AppLogger) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('ConsoleMailProvider is not allowed in production');
  }
}

this.logger.log(`[Development email captured] To: ${to.email} Subject: ${sanitizedSubject}`);
// Never log htmlContent or OTP values at any level.
```

### DB-01 — migration for dead columns

The implemented `DropUnusedAuthColumns1770000000001` migration drops only these four columns and their now-unused check constraints. Its `down()` recreates empty columns and the constraints; the dropped values cannot be recovered. Back up the database before applying the migration.

Wiring `revokedBy`:

```ts
async revokeSession(
  sessionId: string,
  reason: SessionRevokeReason,
  revokedBy?: string,
): Promise<void> {
  await this.sessionRepo.update(
    { id: sessionId, revokedAt: IsNull() },
    { revokedAt: new Date(), revokeReason: reason, revokedBy: revokedBy ?? null },
  );
  await this.revocation.revokeMany([sessionId]);
}
```

### DB-02 — baseline guard

Before:

```ts
if (await queryRunner.hasTable('users')) return;
```

After:

```ts
const expected = [
  'users',
  'user_credentials',
  'user_sessions',
  'password_reset_tokens',
  'user_oauth_accounts',
] as const;
const existing: string[] = [];
for (const table of expected) {
  if (await queryRunner.hasTable(table)) existing.push(table);
}
if (existing.length === expected.length) return;
if (existing.length > 0) {
  throw new Error(
    `Partial schema detected (found: ${existing.join(', ')}). ` +
      `Missing: ${expected.filter((t) => !existing.includes(t)).join(', ')}. ` +
      'Reconcile manually; refusing to create a partial baseline.',
  );
}
// proceed with the full DDL
```

### DB-03 — unused injections

Before:

```ts
private readonly passwordResetTokenRepo: PasswordResetTokenRepository,
private readonly userOAuthAccountRepo: UserOAuthAccountRepository,
```

After: both lines and their imports are removed. Any future password-reset or OAuth services own their respective repositories.

## 6. Dependencies

- **Phase 0** removed the literal TTLs; the split must not reintroduce them.
- **Phase 1** removed dead code and fixed `retryAfterMs`; `AuthSessionIssuer` relies on the single token-response shape.
- **Phase 2** declares `QUEUE_WORKERS_ENABLED`, `OTP_EXPIRATION_TIME` is already declared; INF-04 derives the job age from it.
- **Phase 3** moved guard/scheduler ownership; SVC-02 depends on `ScheduleModule` being owned by `AppModule`.

## 7. Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| A behavior change hides in the service split | High | High | Characterization tests before each extraction; extract one service per PR; keep `AuthService` signatures identical. |
| Transaction boundary moves from signup to the issuer | Medium | High | `createSessionWithin` runs inside the caller's `EntityManager`; signup still creates the user in the same transaction. Assert with the existing rollback integration test. |
| Compensation ordering changes | Medium | Critical | Do not touch the order: DB commit → Redis JTI → cookie. `finalize`/`activate` only move code; add a test where the Redis write throws and the session is revoked. |
| Cron handlers stop logging failures | Medium | Low | Keep the `logger.error`; remove only the `throw`. Add a test that the method resolves after a failure. |
| Dropping columns loses historical values and cannot be reversed by a down migration | Medium | High | Drop only verified dead columns; explicitly label data rollback as irreversible, require backups, and list the columns in release notes. |
| Baseline guard change rejects an existing partially-migrated DB at startup | Low | High | The guard only runs on `migration:run`, not at app startup. The error names the missing tables and tells the operator what to do. |
| Logger becomes per-consumer and opens many file streams | Medium | High | Remove the file sink, or move it to a single `LogFileWriter`; do not keep `createWriteStream` in the transient class. |
| Console provider guard breaks an integration test that boots with `NODE_ENV=test` | Low | Low | The guard triggers only for `production`. |

## 8. Validation Checklist

### Service split

- [x] Characterization tests prove concurrent login session-limit eviction at `MAX_ACTIVE_SESSIONS` revokes the oldest session through the standard path.
- [x] Characterization tests cover concurrent refresh-rotation races, reuse grace, and recovery behavior.
- [x] `AuthService` has no business logic beyond delegation, and its constructor has at most four dependencies.
- [x] `AuthController` was not changed during the service extraction.
- [x] `AuthService` has no reference to `PasswordResetTokenRepository` or `UserOAuthAccountRepository`.
- [x] Signup atomicity: a failure after user creation but before commit leaves no user, no session, no credential.
- [x] Login: wrong password, unknown email, inactive user, and locked identifier behave exactly as in Phase 1.
- [x] Refresh: rotation, reuse detection, grace window, and recovery on Redis failure behave exactly as before.
- [x] `rg "createSessionWithTokens" src/` returns no matches.
- [x] Characterization tests exist for success, Redis throw, refused active state, and cookie failure.
- [x] `RedisUnavailableError` maps to `503` after session compensation; unexpected non-Redis errors are rethrown after compensation, not converted to `503`.
- [x] Cookie/finalization failure compensates the session and preserves the original error if compensation itself also fails.

### Sessions ownership

- [x] `SessionsService` has no `@Cron` decorator.
- [x] `SessionMaintenanceService` owns both jobs and does not rethrow.
- [x] `SessionRevocationWriter` owns all fence retries and is the only session revocation path that writes `auth:revoked:*`.
- [x] Reconciliation and cleanup are covered by focused service tests.

### Queue

- [x] `DEFAULT_JOB_OPTIONS` is defined once.
- [x] Mail overrides only the documented fields.
- [x] OTP mail jobs expire at `OTP_EXPIRATION_TIME`; unrelated notification jobs retain their existing general mail lifetime.
- [x] Tests verify OTP-specific expiry and the non-OTP lifetime.

### Logging and mail

- [x] `Bearer <token>` and `token=...` in a message are redacted.
- [x] `setContext` sets the context for that instance.
- [x] No file stream is opened per consumer; the shared writer closes on shutdown.
- [x] `mailEvent` is emitted on enqueue and permanent failure.
- [x] `ConsoleMailProvider` throws in production and never logs OTP HTML at `info`, `debug`, or any other level.

### Data

- [x] The migration drops only verified dead columns; documentation states that a down migration can recreate columns but cannot restore dropped data.
- [x] `revokedBy` is populated for user logout and session-limit revocation.
- [x] `lastUsedAt` is updated on successful refresh and restored when refresh finalization rolls back.
- [x] The baseline guard rejects partial schemas, creates an empty baseline, and skips a complete schema.
- [x] `npm run test:migrations` passes.

### Validation

- [x] `npm run build`
- [x] `npm run lint` (passes with existing warnings)
- [x] `npm test`
- [x] `npm run test:integration`
- [x] `npm run test:migrations`

**Process note:** The concurrent-login eviction characterization predated the service split. The concurrent-refresh race test was added after extraction, so the required pre-extraction timing for that particular characterization was not met; it now verifies the preserved behavior against PostgreSQL and Redis.

## 9. Acceptance Criteria

- [x] `AuthService` is a façade; signup, login, refresh, and logout live in dedicated services, all with the same external behavior.
- [x] Session issuance and post-commit finalization exist once, with the revocation-fence order preserved.
- [x] `AuthSessionIssuer` reserves `503` for `RedisUnavailableError`; all other errors retain their original type/status after compensation.
- [x] `SessionsService` contains no scheduling or retry loops; maintenance and fence writes have their own owners.
- [x] Exactly one queue job-options base exists; OTP expiry is per job type and does not shorten non-OTP mail lifetime.
- [x] The logger is correctly transient, redacts string-borne secrets, does not leak streams, and uses `mailEvent`.
- [x] The console mail provider cannot run in production and never logs OTP HTML or codes at any level.
- [x] Dead columns are dropped; `revoked_by` and `last_used_at` are populated; the baseline migration refuses a partial schema.
- [x] Every behavior-preservation test passes, including the refresh-race and revocation-fence integration suites.
