# Refactoring Progress Log — `nest-auth-starter`

## Phase 0 — DONE — 2026-11-27

Baseline:
- `npm run lint`: PASS (`0` errors, `58` warnings across `369` files)
- `npm run build`: PASS (`nest build` exit `0`)
- `npm test`: PASS (`85/85` suites, `438/438` tests; note: initial cold-SWC parallel run hit a transient `15000ms` timeout in `src/modules/iam/iam.module.spec.ts`, passed in `8.19s` on immediate warm re-run)
- Pre-existing baseline notes (outside Phase 0 scope):
  1. `npx tsc -p tsconfig.spec.json --noEmit` fails on pre-existing untouched `test/*.int-spec.ts` files (`ioredis` namespace type, missing `@types/pg`, `src/**/*.d.ts` excluded from `tsconfig.spec.json`), scheduled for `T-11` (Phase 2). `npx tsc -p tsconfig.build.json --noEmit` passes (`0` errors), and zero new type errors were introduced in any Phase 0 `.spec.ts` file.
  2. `test/oauth-repositories.int-spec.ts` and `test/totp-repositories.int-spec.ts` had pre-existing missing `UserSessionEntity` / `UserOAuthAccountEntity` entries in their standalone `DataSource({ entities })` arrays from baseline `UserEntity` `@OneToMany` relations; fixed during Phase 0 integration gate verification.

Phase 0 Gate Results:
- `npm run lint`: PASS (`0` errors, `57` warnings across `370` files)
- `npx tsc -p tsconfig.build.json --noEmit`: PASS (`0` errors)
- `npm run build`: PASS (`nest build` exit `0`)
- `npm test`: PASS (`85/85` suites, `447/447` tests)
- `npm run check:deploy-config`: PASS (`1/1` suite, `3/3` tests)
- `npm run test:migrations`: PASS (`1/1` suite, `5/5` tests, `schemaDiff.upQueries === []`)
- `npm run test:integration`: PASS (`10/10` suites, `109/109` tests)
- `npm run test:e2e`: PASS (`1/1` suite, `3/3` tests)

| Task | Status | Commit | Tests added | Notes |
|------|--------|--------|-------------|-------|
| `T-01` | DONE | `774dcc9` | +3 unit tests (`custom-throttler.guard.spec.ts`: header/cookie rotation invariance, IPv6 `/64` bucket sharing, 16-request `429` burst enforcement) | Keyed `CustomThrottlerGuard.getGuestTracker()` strictly on `normalizeIp(req.ip)`. |
| `T-02` | DONE | `6ed6d27` | +2 unit tests (`admin-users.service.spec.ts`), +1 controller test (`admin-users.controller.spec.ts`), migration round-trip (`migrations.migration.int-spec.ts`), +1 live HTTP+Redis integration test (`auth-http.int-spec.ts`) | Added reversible `1770000000007-AddRoleChangedSessionRevokeReason` migration, enforced `SUPER_ADMIN`-only management of `ADMIN` accounts & no self-mutation, and revoked PostgreSQL + Redis sessions on role change or suspension. Re-exported `openapi.json`. |
| `T-03` | DONE | `5a6151e` | +1 unit test (`otp.service.spec.ts`), +1 unit test (`auth.service.spec.ts`), +1 unit test (`password-management.service.spec.ts`), +2 live HTTP+Redis integration tests (`auth-http.int-spec.ts`) | Added atomic `acquire-mail-slot.lua` / `rollback-mail-slot.lua` (`60s` cooldown + `5/3600s` cap) for `AccountExists` and `PasswordReset` dispatches while preserving `202` payloads, `noop` queue parity, and `200ms` timing floors. |
| `T-04` | DONE | `f63b49a` | +1 unit test (`env.schema.spec.ts` covering `HMAC_PEPPERS`, hex/base64 `TOTP_ENCRYPTION_KEYS`, and `COOKIE_SECRET`) | Added `isPlaceholderOrLowEntropySecret()` guard in `NODE_ENV=production`, blanked out example secrets in `.env.example`, and corrected `GOOGLE_CALLBACK_URL` port to `3000`. |

### Decisions needing owner input
- **`T-02` — `POLICY DECISION: confirm with owner`:** Implemented the two-tier admin rule where only `SUPER_ADMIN` may create, promote, demote, suspend, or delete `ADMIN` accounts (`ADMIN` manages `USER` accounts only), self-mutation (`id === actor.userId`) is forbidden on both `PATCH` and `DELETE`, and any `role` change or `SUSPENDED` transition immediately revokes all active PostgreSQL + Redis sessions.

### Deviations from plan
- **Integration suite entity list repair:** Added `UserSessionEntity` (and `UserOAuthAccountEntity`) to the standalone `DataSource` `entities` arrays in `test/oauth-repositories.int-spec.ts` and `test/totp-repositories.int-spec.ts` so TypeORM could resolve baseline `UserEntity` `@OneToMany` inverse relations during `npm run test:integration`.
- **`tsconfig.spec.json` baseline errors:** `tsc -p tsconfig.build.json --noEmit` is completely clean; pre-existing `tsconfig.spec.json` errors in untouched `test/*.int-spec.ts` files were left for `T-11` (Phase 2) per strict phase-scoping rules.

### Follow-ups discovered (not implemented)
- `T-06` (Phase 1) will migrate `OtpService.acquireMailSlot` along with OTP/signup/OAuth/lockout Redis keys from `PepperService` (`HMAC_PEPPERS`) to the dedicated non-rotating `REDIS_KEY_SECRET` per the Phase 1 override.
- `src/modules/iam/iam.module.spec.ts` occasionally approaches the `15000ms` default Vitest timeout on cold parallel SWC runs due to synchronous 2048-bit RSA key generation.
