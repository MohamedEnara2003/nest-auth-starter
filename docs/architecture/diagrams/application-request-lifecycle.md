# Application Request Lifecycle

This is the order in which an HTTP request is processed, taken from [app.bootstrap.ts](../../../src/app.bootstrap.ts), [app.module.ts](../../../src/app.module.ts), [common.module.ts](../../../src/common/common.module.ts) and [interceptors.module.ts](../../../src/common/interceptors/interceptors.module.ts).

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant F as Fastify
    participant H as Hooks
    participant G as Global guards
    participant R as Route guards
    participant I as Interceptors
    participant P as CustomValidationPipe
    participant Ctl as Controller and services
    participant X as AllExceptionFilter

    C->>F: HTTP request to /api/v1/...
    F->>H: "@fastify/cookie parses cookies"
    H->>H: "onRequest: installRequestContextHook (requestId, IP, UA, deviceId into CLS)"
    H->>H: "@fastify/helmet security headers"
    F->>G: CookieCsrfGuard (Origin check on unsafe methods when auth cookies are present)
    G->>G: AccessTokenGuard (skipped by @Public, else Bearer RS256 + Redis session snapshot)
    G->>G: CustomThrottlerGuard (named throttlers from @AuthThrottle)
    G->>R: "RolesGuard via @AdminController / @Roles, CaptchaGuard via @RequireCaptcha"
    R->>I: RequestIdInterceptor, then ResponseInterceptor
    I->>P: whitelist + forbidNonWhitelisted + transform
    P->>Ctl: handler runs (TransactionService for writes)
    Ctl-->>I: plain DTO, Paginated, or ResponseMessageResult
    I-->>F: "success envelope {success, statusCode, message, data, meta?, timestamp, path, requestId}"
    Note over F: "onSend: installAuthNoStoreHook sets Cache-Control no-store"
    F-->>C: response
    Ctl--xX: exception thrown at any stage
    X-->>C: "error envelope {success:false, statusCode, errorCode, message, issues?, ...}"
```

Notes:
- `installAuthNoStoreHook` is an `onSend` hook. It forces `no-store` on `/api/v1/(auth|sessions|users|admin)` and applies a default no-store header elsewhere (see [no-store-header.ts](../../../src/common/http/no-store-header.ts)).
- If a guard throws, the interceptors, pipe and handler never run. The filter still formats the error.
- `RedisUnavailableError` is mapped to HTTP 503 in the filter, so Redis-dependent guards fail closed.
