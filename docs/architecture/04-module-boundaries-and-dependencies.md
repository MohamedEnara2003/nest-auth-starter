# 04: Module Boundaries and Dependencies

## Contents
- [Module inventory](#module-inventory)
- [Dependency direction and rules](#dependency-direction-and-rules)
- [Circular dependency prevention](#circular-dependency-prevention)
- [Related diagram](#related-diagram)

## Module inventory

### Root and foundation modules

| Module | Path | Scope | Imports | Exports |
|---|---|---|---|---|
| `AppModule` | [app.module.ts](../../src/app.module.ts) | Root | `ConfigModule`, `ScheduleModule`, `EventEmitterModule`, `CommonModule`, `DatabaseModule`, `RedisModule`, `CustomThrottlerModule`, `CookieModule`, `CustomJwtModule`, `QueueModule`, `IamModule`, `HealthModule` | — |
| `ConfigModule` | [config.module.ts](../../src/config/config.module.ts) | Global (`NestConfigModule.forRoot({ isGlobal: true })`) | `NestConfigModule` | — |
| `CommonModule` | [common.module.ts](../../src/common/common.module.ts) | `@Global()` | `ClsModule`, `AppI18nModule`, `LoggerModule`, `InterceptorsModule` | `ClsModule`, `RequestContextService`, `RolesGuard`, `AppI18nModule`, `LoggerModule`, `InterceptorsModule` |
| `AppI18nModule` | [i18n.module.ts](../../src/common/i18n/i18n.module.ts) | Scoped to `CommonModule` (re-exported) | `I18nModule` | `CustomI18nService` |
| `LoggerModule` | [logger.module.ts](../../src/common/logger/logger.module.ts) | Scoped to `CommonModule` (re-exported) | — | `AppLogger` |
| `InterceptorsModule` | [interceptors.module.ts](../../src/common/interceptors/interceptors.module.ts) | Scoped to `CommonModule` (re-exported) | — | — (registers `RequestIdInterceptor`, `ResponseInterceptor` as `APP_INTERCEPTOR`) |

### Infrastructure modules (`src/infrastructure/`)

| Module | Scope | Imports | Exports |
|---|---|---|---|
| `DatabaseModule` | Explicit | `ConfigModule`, `TypeOrmModule.forRootAsync` | `TransactionService` |
| `RedisModule` | `@Global()` | — | `REDIS_CLIENT`, `CacheService`, `AuthStateService` |
| `CryptoModule` | Explicit | `ConfigModule` | `HashingService`, `PepperService`, `RedisKeyHasherService`, `EncryptionService` |
| `CustomJwtModule` | `@Global()` | `JwtModule` | `CustomJwtService` |
| `CookieModule` | `@Global()` | — | `CookieService` |
| `QueueModule` | `@Global()` | `BullModule.forRootAsync`, `BullModule.registerQueue` (`mail`) | Registered queues, `QueueHealthService` |
| `MailModule` | Explicit | — (uses global `QueueModule`, `ConfigModule`) | `MailProducer` |
| `CustomThrottlerModule` | `@Global()` | `RedisModule`, `ThrottlerModule.forRootAsync` | `ThrottlerModule`, `RedisThrottlerStorage`, `CustomThrottlerGuard` |
| `CaptchaModule` | Explicit | — | `CAPTCHA_VERIFIER`, `CaptchaGuard` |

### Feature modules (`src/modules/`)

| Module | Purpose | Imports | Public exports | Key internal (non-exported) components |
|---|---|---|---|---|
| `HealthModule` | Liveness, readiness, queue health | — (uses global `RedisModule`, `QueueModule`, TypeORM `DataSource`) | — | `HealthController`, `HealthService` |
| `IamModule` | Aggregate IAM module | `AuthAuditModule`, `AuthModule`, `CredentialsModule`, `OAuthModule`, `OtpModule`, `SessionsModule`, `TotpModule`, `UsersModule` | `AuthModule`, `UsersModule` | — |
| `AuthModule` | Login, signup, refresh, logout, password reset/change, OAuth HTTP flows | `MailModule`, `CryptoModule`, `OtpModule`, `OAuthModule`, `TotpModule`, `UsersModule`, `SessionsModule`, `CredentialsModule`, `AuthAuditModule`, `DatabaseModule`, `CaptchaModule` | `AuthService`, `CookieCsrfGuard`, `AccessTokenGuard` | `AuthController`, `LoginService`, `SignupService`, `RefreshService`, `PasswordManagementService`, `OAuthAuthService`, `AuthSessionIssuer`, `LoginAttemptService`, `LoginChallengeService` |
| `UsersModule` | Self-service profile, security settings, admin user CRUD | `TypeOrmModule([UserEntity])`, `SessionsModule`, `CredentialsModule`, `DatabaseModule`, `CryptoModule`, `OtpModule`, `OAuthModule`, `TotpModule`, `AuthAuditModule`, `MailModule` | `UsersService` | `UsersController`, `AdminUsersController`, `AdminUsersService`, `UserSecurityService`, `LegacyTwoFactorResetNotifier`, `UserRepository` |
| `SessionsModule` | Session persistence, listing, revocation, maintenance cron | `TypeOrmModule([UserSessionEntity])`, `RedisModule`, `DatabaseModule`, `AuthAuditModule` | `SessionsService` | `SessionsController`, `SessionRepository`, `SessionRevocationWriter`, `SessionMaintenanceService` |
| `CredentialsModule` | Password credentials, password reset tokens, step-up verification | `TypeOrmModule([UserCredentialEntity, PasswordResetTokenEntity])`, `CryptoModule`, `RedisModule` | `UserCredentialRepository`, `PasswordResetTokenRepository`, `CredentialVerificationService` | `PasswordResetCleanupService` |
| `OtpModule` | Redis-backed OTP generation, cooldowns, verification | `CryptoModule`, `MailModule` | `OtpService` | `OtpScripts` |
| `TotpModule` | TOTP secret encryption, verification, recovery codes | `CryptoModule`, `DatabaseModule`, `TypeOrmModule([UserTotpCredentialEntity, UserRecoveryCodeEntity])` | `TotpService` | `TotpCryptoService`, `UserTotpCredentialRepository`, `UserRecoveryCodeRepository` |
| `OAuthModule` | Google OIDC client, Redis state/handoff, linked accounts | `TypeOrmModule([UserOAuthAccountEntity])`, `CryptoModule`, `DatabaseModule`, `RedisModule` | `UserOAuthAccountRepository`, `GoogleOidcClientService`, `OAuthStateService`, `OAuthAccountService` | — |
| `AuthAuditModule` | Audit log persistence, event listener, admin audit API | `TypeOrmModule([AuthAuditLogEntity])`, `CryptoModule`, `DatabaseModule`, `RedisModule` | `AuthAuditService`, `AuthAuditLogRepository` | `AuthAuditController`, `AdminAuthAuditService`, `AuthAuditListener`, `AuditContextEnricher`, `AuditMetadataSanitizer`, `AuthAuditMaintenanceService` |

### CLI modules (`src/scripts/`)

| Module | Purpose | Imports |
|---|---|---|
| `SuperAdminInitializationModule` | Standalone Nest application context for `npm run init:super-admin` | `ConfigModule`, `CommonModule`, `DatabaseModule`, `CryptoModule`, `RedisModule`, `TypeOrmModule([UserEntity, UserCredentialEntity, UserSessionEntity])` |

## Dependency direction and rules

1. **Allowed dependencies:**
   - `modules/*` → `infrastructure/*`, `common/*`, `config/*`, and exported providers of sibling/leaf feature modules.
   - `infrastructure/*` → `common/*`, `config/*`, and other `infrastructure/*` modules.
   - `common/*` → `config/*` (and `common/*`).
2. **Prohibited dependencies:**
   - `common/*` and `infrastructure/*` must **never** import runtime code from `modules/*`.
   - Feature modules must **never** import internal (non-exported) services or repositories from another module directly; use the owning module's `exports`.
   - Repositories must **never** be injected across module boundaries unless explicitly exported (like `UserCredentialRepository`, `PasswordResetTokenRepository`, `UserOAuthAccountRepository`, `AuthAuditLogRepository`).
3. **Global vs explicit modules:** Even though `RedisModule` is `@Global()`, several modules (`AuthAuditModule`, `CredentialsModule`, `OAuthModule`, `SessionsModule`, `CustomThrottlerModule`) import it explicitly so their test harnesses and dependency graphs stay self-documenting.

## Circular dependency prevention

- `forwardRef()` is **not used anywhere** in `src/` and is prohibited unless explicitly approved.
- Cross-cutting events break potential cycles: `TotpService` emits `SECURITY_EVENTS.*` via `EventEmitter2` instead of importing `AuthAuditModule`.
- Downstream token-claim extensions use the `AUTH_CLAIMS_CONTRIBUTOR` Symbol port (`src/infrastructure/jwt/auth-claims-contributor.interface.ts`) instead of modifying `CustomJwtModule` to import feature modules.
- Guard wiring note: `AppModule` imports `CookieCsrfGuard` and `AccessTokenGuard` from `modules/iam/auth/guards/` and registers them via `useExisting` because `AuthModule` exports them (documented in [17 § Findings](17-architecture-decisions.md#architecture-findings-and-recommendations)).

## Related diagram

See [diagrams/module-dependency-map.md](diagrams/module-dependency-map.md) for the full visual graph.

**When to update this doc:** Whenever a module is added, removed, or its `imports` / `exports` change.
