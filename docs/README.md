# Documentation Index — `nest-auth-starter`

Welcome to the official engineering documentation for **`nest-auth-starter`**. This directory contains both:
1. **The Frontend Planning Blueprint (`docs/frontend/`)** — Complete, implementation-ready specifications for AI coding agents and frontend engineers building the web client against the NestJS 12 + Fastify v5 API.
2. **Backend Architecture & Refactoring Plans (`docs/*.md`, `docs/implementation/`, `docs/refactoring/`)** — Preserved architectural specifications for the completed backend subsystems.

---

## 1. Source-of-Truth Hierarchy (Mandatory Rules for AI Agents)

When implementing or extending the frontend application, follow this strict authority order:

1. **Primary Contract Authority — [`../openapi.json`](../openapi.json) (`OpenAPI 3.0.0`):**
   - Authoritative source for all **35** paths, **39** HTTP operations, **56** component schemas (**20** request body DTOs, **26** response/envelope/error DTOs, **10** enums), security schemes (`bearer`, `refresh-cookie`, `signup-cookie`, `oauth-tx-cookie`, `oauth-handoff-cookie`), parameters, and status codes.
   - Regenerate anytime via `npm run openapi:export` (or inspect live in dev at `/api/v1/docs` and `/api/v1/openapi.json`).
   - Generate frontend TypeScript types directly from `openapi.json`—never hand-maintain duplicate DTO interfaces.
2. **Secondary Behavioral Authority — Backend Source Code (`src/`):**
   - Clarifies guard ordering (`CookieCsrfGuard` -> `AccessTokenGuard` -> `CustomThrottlerGuard` -> `RolesGuard`), cookie attributes (`__Host-signup_token`, `oauth_tx`, `oauth_handoff`, `__Secure-iam_rt`), OAuth `#code` / `#status` / `#error` fragment redirects, `hasPassword` / `twoFactorEnabled` step-up rules, and session revocation side effects.
3. **Zero Fabrication Policy:**
   - Never invent endpoints, request fields, response properties, or unverified roles.
   - Check [unresolved-questions.md](./frontend/references/unresolved-questions.md) whenever encountering a product, visual, or stack decision not settled by the backend contract.

---

## 2. Directory Structure

```text
docs/
├── README.md                                       # Master documentation entry point (this file)
│
├── frontend/                                       # Frontend Implementation Blueprint (26 files)
│   ├── 00-project-overview.md
│   ├── 01-backend-analysis.md
│   ├── 02-frontend-requirements.md
│   ├── 03-frontend-architecture.md
│   ├── 04-routing-and-navigation.md
│   ├── 05-authentication-and-authorization.md
│   ├── 06-api-integration.md
│   ├── 07-data-models-and-types.md
│   ├── 08-state-management.md
│   ├── 09-design-system-and-ui-guidelines.md
│   ├── 10-feature-implementation-plan.md
│   ├── 11-error-handling-and-validation.md
│   ├── 12-security-guidelines.md
│   ├── 13-testing-strategy.md
│   ├── 14-implementation-roadmap.md
│   │
│   ├── features/                                   # Backend-grounded feature specifications (6 files)
│   │   ├── authentication.md
│   │   ├── oauth-and-linked-accounts.md
│   │   ├── profile-and-account.md
│   │   ├── two-factor-security.md
│   │   ├── session-management.md
│   │   └── admin-auth-audit.md
│   │
│   └── references/                                 # Canonical inventories & matrices (5 files)
│       ├── api-endpoints-inventory.md
│       ├── dto-inventory.md
│       ├── roles-and-permissions.md
│       ├── response-contracts.md
│       └── unresolved-questions.md
│
├── auth-plan.md                                    # Backend session, 2FA & OAuth lifecycle notes
├── oauth-google-plan.md                            # Backend Google OAuth 2.0 / OIDC architecture
├── totp-2fa-refactoring-plan.md                    # Backend RFC 6238 TOTP & recovery codes design
├── auth-audit-logs-plan.md                         # Backend AdminModule & auth_audit_logs design
├── super-admin-initialization-plan.md              # Operator-only Super Admin bootstrap script plan
├── implementation/                                 # Historical backend feature phase plans (Phases 1–5)
└── refactoring/                                    # Backend refactoring & hygiene plans
```

*(Note on `features/` naming: Instead of generic placeholder names like `user-management.md` or `admin-management.md`—which would falsely imply admin user CRUD endpoints that do not exist in the backend—feature files are named accurately after the verified capabilities: `profile-and-account.md`, `two-factor-security.md`, `oauth-and-linked-accounts.md`, `session-management.md`, and `admin-auth-audit.md`.)*

---

## 3. Mandatory Reading Order for Frontend AI Agents

Before writing any frontend code, read the blueprint in this order:

1. **Orientation & Scope:** [00-project-overview.md](./frontend/00-project-overview.md) -> [01-backend-analysis.md](./frontend/01-backend-analysis.md) -> [unresolved-questions.md](./frontend/references/unresolved-questions.md) (confirm `UQ-01` stack choice first!).
2. **Wire Contracts & Security:** [response-contracts.md](./frontend/references/response-contracts.md) -> [05-authentication-and-authorization.md](./frontend/05-authentication-and-authorization.md) -> [12-security-guidelines.md](./frontend/12-security-guidelines.md).
3. **Architecture, Client Core & Types:** [03-frontend-architecture.md](./frontend/03-frontend-architecture.md) -> [06-api-integration.md](./frontend/06-api-integration.md) -> [07-data-models-and-types.md](./frontend/07-data-models-and-types.md) -> [08-state-management.md](./frontend/08-state-management.md) -> [11-error-handling-and-validation.md](./frontend/11-error-handling-and-validation.md).
4. **Routing, UI & Features:** [04-routing-and-navigation.md](./frontend/04-routing-and-navigation.md) -> [09-design-system-and-ui-guidelines.md](./frontend/09-design-system-and-ui-guidelines.md) -> [02-frontend-requirements.md](./frontend/02-frontend-requirements.md) -> [10-feature-implementation-plan.md](./frontend/10-feature-implementation-plan.md) + each file in `docs/frontend/features/`.
5. **Execution & Verification:** Follow [14-implementation-roadmap.md](./frontend/14-implementation-roadmap.md) phase by phase and validate with [13-testing-strategy.md](./frontend/13-testing-strategy.md), [api-endpoints-inventory.md](./frontend/references/api-endpoints-inventory.md), [dto-inventory.md](./frontend/references/dto-inventory.md), and [roles-and-permissions.md](./frontend/references/roles-and-permissions.md).

---

## 4. End-to-End Traceability & Coverage Matrix

| Metric | Discovered in Backend / `openapi.json` | Documented in `docs/frontend/` | Coverage |
|---|---:|---:|---:|
| HTTP Controllers | `5` | `5` | **100%** |
| Unique OpenAPI Paths | `35` | `35` | **100%** |
| Total HTTP Endpoints | `39` | `39` | **100%** |
| OpenAPI Component Schemas (`components.schemas`) | `56` (`20` Req + `26` Resp + `10` Enums) | `56` | **100%** |
| Path / Query Parameter DTO Classes (`src/`) | `2` (`OAuthProviderParamDto`, `RevokeSessionsQueryDto`) | `2` | **100%** |
| OpenAPI Security Schemes | `5` (`bearer` + `4` `HttpOnly` cookies) | `5` | **100%** |
| Identified Frontend Feature Domains | `6` | `6` (`features/*.md`) | **100%** |
| Frontend Routes Specified | `12` (+ `*` `404`) | `12` | **100%** |
| Features with Open Product/Stack Questions | `6` (`UQ-01`–`UQ-12` tracked explicitly) | `12` questions + `8` assumptions | **100% Tracked** |

### Module -> Endpoint -> Feature -> Route Traceability

| Backend Module | Endpoints | Key DTOs | Frontend Feature Spec | Frontend Routes |
|---|---:|---|---|---|
| `AuthModule` (Core Auth) | `12` | `LoginDto`, `VerifyLoginDto`, `VerifyLoginRecoveryDto`, `Signup*Dto`, `*PasswordResetDto`, `SessionTokenResponseDto`, `LoginChallengeResponseDto` | [authentication.md](./frontend/features/authentication.md) | `/login`, `/login/2fa`, `/signup`, `/forgot-password`, `/reset-password` |
| `AuthModule` + `UsersModule` (OAuth) | `6` | `OAuthProviderParamDto`, `OAuthExchangeDto`, `OAuthReauthenticateDto`, `LinkedOAuthAccountsResponseDto`, `OAuthLinkStartResponseDto` | [oauth-and-linked-accounts.md](./frontend/features/oauth-and-linked-accounts.md) | `/auth/oauth/callback`, `/settings/security` |
| `UsersModule` + `AuthModule` (Profile/Account) | `7` | `UpdateProfileDto`, `UserProfileResponseDto`, `ChangePasswordDto`, `RequestEmailChangeDto`, `VerificationCodeDto`, `DeleteAccountDto` | [profile-and-account.md](./frontend/features/profile-and-account.md) | `/settings/profile`, `/settings/security`, `/settings/danger` |
| `UsersModule` (TOTP 2FA) | `5` | `ReauthenticateDto`, `VerificationCodeDto`, `DisableTwoFactorDto`, `ReauthenticateWithTotpDto`, `TotpSetupResponseDto`, `RecoveryCodes*Dto` | [two-factor-security.md](./frontend/features/two-factor-security.md) | `/settings/security` |
| `SessionsModule` | `3` | `RevokeSessionsQueryDto`, `SessionResponseDto`, `SessionDeviceInfoResponseDto` | [session-management.md](./frontend/features/session-management.md) | `/settings/sessions` |
| `AdminAuthAuditModule` (+ `HealthModule`) | `3` (+ `3` probes) | `AuthAuditRecordResponseDto`, `LivenessResponseDto`, `ReadinessResponseDto`, `QueuesHealthResponseDto` | [admin-auth-audit.md](./frontend/features/admin-auth-audit.md) | `/admin/audit-logs`, `/admin/audit-logs/:id` |

---

## 5. Known Limitations & Pending Decisions Summary

Before starting Phase 1 implementation, review [unresolved-questions.md](./frontend/references/unresolved-questions.md):
1. **Frontend Tech Stack (`UQ-01`):** Framework, router, query library, and UI toolkit must be approved.
2. **Same-Origin / Same-Site Deployment (`UQ-09`):** Required by `__Host-signup_token` (`Secure; SameSite=Strict; Path=/`), `oauth_tx` / `oauth_handoff` (`SameSite=Lax`), and `CookieCsrfGuard` (`Origin` allow-list).
3. **Admin Audit Pagination (`UQ-05`):** `GET /api/v1/admin/auth-audit` is currently unpaginated on the server; client-side filtering/pagination is required in v1.
4. **Passwordless Google Users (`UQ-07`):** Users with `hasPassword: false` must set a password via the email reset flow before using password-gated security actions.

---

## 6. Existing Backend Reference Documents

- [auth-plan.md](./auth-plan.md) — Session revocation fences, login lockouts, TOTP 2FA, and step-up invariants
- [oauth-google-plan.md](./oauth-google-plan.md) — Google OAuth 2.0 / OIDC architecture
- [totp-2fa-refactoring-plan.md](./totp-2fa-refactoring-plan.md) — RFC 6238 TOTP & Crockford Base32 recovery codes
- [auth-audit-logs-plan.md](./auth-audit-logs-plan.md) — `AdminModule` & `auth_audit_logs` design
- [super-admin-initialization-plan.md](./super-admin-initialization-plan.md) — Idempotent operator-only Super Admin initialization
- [implementation/README.md](./implementation/README.md) — Backend product implementation summary
- [refactoring/README.md](./refactoring/README.md) & [refactoring/architecture-review.md](./refactoring/architecture-review.md) — Backend refactoring roadmap & architecture review
