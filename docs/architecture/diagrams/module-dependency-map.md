# Module Dependency Map

The edges are the `imports` arrays of each `*.module.ts`. Modules marked "global" are available everywhere without an import edge. There are **no cycles** and `forwardRef` is not used anywhere in `src/`.

```mermaid
flowchart TD
    App["AppModule"]

    subgraph Global["Global (@Global or isGlobal)"]
        Config["ConfigModule"]
        Common["CommonModule"]
        Redis["RedisModule"]
        Cookie["CookieModule"]
        Jwt["CustomJwtModule"]
        Queue["QueueModule"]
        Throttler["CustomThrottlerModule"]
    end

    subgraph InfraLocal["Infrastructure (imported explicitly)"]
        Database["DatabaseModule"]
        Crypto["CryptoModule"]
        Mail["MailModule"]
        Captcha["CaptchaModule"]
    end

    subgraph IAM["IamModule (feature aggregate)"]
        Auth["AuthModule"]
        Users["UsersModule"]
        Sessions["SessionsModule"]
        Credentials["CredentialsModule"]
        Otp["OtpModule"]
        Totp["TotpModule"]
        OAuth["OAuthModule"]
        Audit["AuthAuditModule"]
    end

    Health["HealthModule"]

    App --> Config & Common & Database & Redis & Throttler & Cookie & Jwt & Queue
    App --> IAM
    App --> Health

    Auth --> Users & Sessions & Credentials & Otp & Totp & OAuth & Audit
    Auth --> Mail & Crypto & Database & Captcha
    Users --> Sessions & Credentials & Otp & Totp & OAuth & Audit
    Users --> Mail & Crypto & Database
    Sessions --> Audit
    Sessions --> Redis & Database
    Credentials --> Crypto & Redis
    Otp --> Crypto & Mail
    Totp --> Crypto & Database
    OAuth --> Crypto & Database & Redis
    Audit --> Crypto & Database & Redis
    Throttler --> Redis
```

Dependency layers, from top to bottom:

| Layer | Modules |
|---|---|
| Composition | `AppModule`, `IamModule` |
| Feature: orchestrators | `AuthModule`, then `UsersModule` |
| Feature: domain | `SessionsModule` |
| Feature: leaves | `AuthAuditModule`, `CredentialsModule`, `OtpModule`, `TotpModule`, `OAuthModule` |
| Infrastructure | `DatabaseModule`, `RedisModule`, `CryptoModule`, `MailModule`, `QueueModule`, `CustomJwtModule`, `CookieModule`, `CaptchaModule`, `CustomThrottlerModule` |
| Foundation | `ConfigModule`, `CommonModule` |

Known edges that go against this direction are listed in [17-architecture-decisions.md § Findings](../17-architecture-decisions.md#architecture-findings-and-recommendations):
- `AppModule` imports `CookieCsrfGuard` and `AccessTokenGuard` classes from `modules/iam/auth/guards` to register them as `APP_GUARD`. `AuthModule` provides and exports them.
- `SuperAdminInitializationModule` (CLI only) registers `SessionRevocationWriter`, which `SessionsModule` does not export.
