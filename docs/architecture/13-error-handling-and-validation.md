# 13: Error Handling and Validation

## Contents
- [DTO validation pipeline](#dto-validation-pipeline)
- [Custom validation decorators](#custom-validation-decorators)
- [Exception hierarchy and `ErrorCode`](#exception-hierarchy-and-errorcode)
- [Global `AllExceptionFilter` and error envelope](#global-allexceptionfilter-and-error-envelope)
- [Internationalization (en / ar)](#internationalization-en--ar)
- [Sensitive error handling](#sensitive-error-handling)

## DTO validation pipeline

Global `APP_PIPE` in [common.module.ts](../../src/common/common.module.ts) is [CustomValidationPipe](../../src/common/pipes/custom-validation.pipe.ts):
- `whitelist: true` — strips unknown properties.
- `forbidNonWhitelisted: true` — rejects unknown properties with `400 VALIDATION_FAILED`.
- `transform: true` + `enableImplicitConversion: true` — transforms plain payloads into DTO class instances.
- `exceptionFactory` maps `class-validator` `ValidationError[]` into `AppException.validationFailed(issues)`, preserving `validation.<field>.invalid` or `validation.<field>.exclusive` i18n keys.

## Custom validation decorators

Located in `src/common/decorators/validations/`:
- [field.decorator.ts](../../src/common/decorators/validations/field.decorator.ts): reusable field bundles (`@EmailField`, `@PasswordField`, `@UserNameField`, `@ChallengeIdField`, `@VerificationCodeField`, `@RecoveryCodeField`, `@TokenField`, `@LocaleField`, `@BooleanField`).
- [match.decorator.ts](../../src/common/decorators/validations/match.decorator.ts): `@Match('property')` (e.g., `confirmPassword`).
- [mutually-exclusive.decorator.ts](../../src/common/decorators/validations/mutually-exclusive.decorator.ts): `@MutuallyExclusive(...)`.
- [second-factor.decorator.ts](../../src/common/decorators/validations/second-factor.decorator.ts): validates step-up second-factor combinations.

## Exception hierarchy and `ErrorCode`

Application code must throw [AppException](../../src/common/exceptions/app.exception.ts) using an [ErrorCode](../../src/common/exceptions/error-code.enum.ts) enum value (37 codes) and a typed `I18nPath` key:
- Factory helpers: `AppException.validationFailed(issues)`, `.badRequest(code, msg)`, `.unauthorized(code, msg)`, `.forbidden(code, msg)`, `.notFound(code, msg)`, `.conflict(code, msg, retryAfterMs)`, `.tooManyRequests(code, msg, retryAfterMs)`, `.serviceUnavailable(code, msg)`, `.databaseTimeout(retryAfterMs)`, `.unprocessableEntity(code, msg, issues)`, `.internalError(msg)`, `.mailSendFailed(msg)`.

## Global `AllExceptionFilter` and error envelope

[AllExceptionFilter](../../src/common/filters/all-exception.filter.ts) catches **all** exceptions (`@Catch()`):
1. Maps `RedisUnavailableError` → `AppException.serviceUnavailable()` (`503`).
2. Sets `Retry-After` header (in whole seconds, `Math.max(1, Math.ceil(retryAfterMs / 1000))`) when `retryAfterMs` is present.
3. Translates `message` and validation `issues[].message` using `CustomI18nService` and `I18nContext.current(host)`.
4. Strips query strings from `path` (`safePath = request.url.split('?', 1)[0]`) to avoid leaking tokens/codes in error logs or responses.
5. Logs `5xx` errors via `AppLogger.error(...)` with `requestId`, `statusCode`, and `safePath`.
6. Replies with `ApiErrorResponse`:

```json
{
  "success": false,
  "statusCode": 400,
  "errorCode": "VALIDATION_FAILED",
  "message": "Validation failed.",
  "issues": [{ "field": "email", "message": "Invalid email address." }],
  "timestamp": "2026-12-01T00:00:00.000Z",
  "path": "/api/v1/auth/login",
  "requestId": "uuid"
}
```

## Internationalization (en / ar)

- `AppI18nModule` ([i18n.module.ts](../../src/common/i18n/i18n.module.ts)) resolves language from `Accept-Language` (`strict-loose`), falling back to `en`.
- Translation files live in `src/i18n/en/{common,error,mail,response,validation}.json` and `src/i18n/ar/*.json`.
- `src/common/i18n/i18n.module.spec.ts` enforces key parity between `en` and `ar`. Every new key must be added to **both** languages.

## Sensitive error handling

- `5xx` internal errors never expose stack traces, SQL errors, or raw exception messages to clients; clients receive the localized `error.internalError` (or `error.serviceUnavailable`) message.
- Login, signup, and password-reset flows return uniform messages/statuses so attackers cannot distinguish valid vs invalid accounts.

**When to update this doc:** Whenever validation pipe options, `AppException`, `ErrorCode`, `AllExceptionFilter`, or i18n namespaces change.
