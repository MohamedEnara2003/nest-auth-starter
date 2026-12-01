# 01: Project Context

## Purpose

`nest-auth-starter` (package description: *"NestJS Identity & Access Starter Kit"*) is a production-oriented **identity and access management (IAM) backend starter**. Teams clone it to start a new NestJS API that already has hardened authentication, session management and auditing. They then add their own business modules next to `src/modules/iam`.

## Project type

- One deployable **HTTP API** (a modular monolith). It runs in-process background workers (BullMQ) and cron jobs.
- It is a JSON-only API with no server-rendered UI. Helmet's CSP is `default-src 'none'`.
- It is designed to run behind a reverse proxy, which is configured with `TRUST_PROXY_HOPS` or `TRUST_PROXY_CIDRS`.

## Technology stack

| Concern | Technology (from `package.json`) |
|---|---|
| Runtime / language | Node.js 24 (Dockerfile / `@types/node` 24), TypeScript 6, native ESM (`"type": "module"`, `module: nodenext`) |
| Framework | NestJS 12 on `@nestjs/platform-fastify` (Fastify 5) |
| HTTP plugins | `@fastify/cookie`, `@fastify/helmet` |
| Persistence | PostgreSQL 16 (compose/CI image), TypeORM 1.x, `pg` |
| Ephemeral state | Redis 7, `ioredis`, Lua scripts |
| Background jobs | BullMQ via `@nestjs/bullmq` |
| Scheduling / events | `@nestjs/schedule`, `@nestjs/event-emitter` |
| Request context | `nestjs-cls` |
| i18n | `nestjs-i18n` (English `en` and Arabic `ar`) |
| Validation | `class-validator`, `class-transformer` (DTOs), `zod` (environment schema) |
| Auth crypto | `@nestjs/jwt` (RS256), `argon2`, `otpauth` (TOTP), `qrcode`, Node `crypto` (HMAC, AES-256-GCM) |
| OAuth | `openid-client` (Google OIDC) |
| Mail | `nodemailer` (SMTP / Mailpit), console provider |
| Geo / device | `geoip-lite`, `bowser`, `ip-address` |
| API docs | `@nestjs/swagger`, committed `openapi.json` |
| Tooling | Vitest 4 + `unplugin-swc`, oxlint (type-aware), Prettier, Nest CLI (SWC builder) |

## Capabilities (implemented)

- Email signup with OTP verification and a signup-token cookie
- Password login with progressive lockout, optional CAPTCHA (Cloudflare Turnstile), and TOTP 2FA or recovery-code challenge
- RS256 access tokens (10-minute TTL) with key rotation (`JWT_KID` + `JWT_PREVIOUS_PUBLIC_KEYS`)
- Rotating opaque refresh tokens in an HttpOnly cookie, with reuse detection and a grace window
- Server-side sessions stored in PostgreSQL, with instant revocation fencing in Redis
- Session listing and revocation, and a maximum number of active sessions per user
- Password reset by emailed link, and password change with step-up reauthentication
- Profile updates, email change by OTP, and account deletion
- TOTP enrolment and disable, plus recovery-code regeneration
- Google OAuth login, signup, account linking and unlinking (PKCE, state and handoff cookies)
- Admin user management (`/admin/users`) and an admin audit-log viewer (`/admin/auth-audit`)
- An immutable authentication audit log with retention pruning
- A super-admin bootstrap CLI (`npm run init:super-admin`)
- Health, readiness and queue-health endpoints
- Bilingual error and response messages (en/ar)

## What adopters are expected to build

- Business feature modules under `src/modules/<feature>/`, following the patterns in [05](05-module-development-guide.md)
- Optional extra token claims through the `AUTH_CLAIMS_CONTRIBUTOR` seam ([08](08-authentication-and-authorization.md#extension-seams))
- Production deployment: secrets management, TLS PostgreSQL and Redis, and an SMTP provider

## Out of scope / not implemented

| Topic | Status |
|---|---|
| URI or header API versioning (Nest `enableVersioning`) | **Not implemented**. The version is fixed in the prefix `api/v1` |
| Fine-grained permissions / ABAC / policies | **Not implemented**. Only `SystemRoleEnum` (`super_admin`, `admin`, `user`) |
| Multi-tenancy | **Not implemented**. There is only an extension seam (`AUTH_CLAIMS_CONTRIBUTOR`) |
| OAuth providers other than Google | **Not implemented** (`OAuthProvider` enum) |
| SMS / phone verification | **Not implemented**. A `phone` column exists, but no flow uses it |
| Metrics, tracing, APM | **Not implemented**. `@nestjs/observe` is a dependency but is unused |
| WebSockets, GraphQL, microservices transport | **Not implemented** |
| Static file serving | **Not implemented**. `@fastify/static` is a dependency but is unused |
| Frontend | Out of scope. A separate frontend at `APP_URL` is assumed |
