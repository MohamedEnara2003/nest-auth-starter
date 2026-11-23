# Phase 3 — Module Ownership and Role Guard

**Status:** Completed
**Depends on:** Phase 1 (JWT error contract), Phase 2 (validated configuration)
**Findings:** MOD-01, MOD-02, AUTHZ-01
**Delivery:** Two bounded pull requests: module lifecycle ownership, then opt-in role authorization.

## 1. Phase Objective

Make application-wide lifecycle ownership explicit and make the existing enum-based role guard usable without introducing a permissions framework or changing the modular-monolith boundaries.

After this phase:

- `AppModule` owns global guards and scheduler initialization.
- `AuthModule` continues to provide and export its feature services and guards but does not independently install application-wide policy.
- `@Roles(...)` works when explicitly applied to a controller guarded by `RolesGuard`.
- Routes without role metadata remain unaffected by `RolesGuard`; insufficient role is `403`, not `401`.

## 2. Scope

### In scope

- `src/modules/auth/auth.module.ts` — remove `APP_GUARD` bindings and redundant `RedisModule` import; export guard providers for application composition.
- `src/app.module.ts` — register the existing global guards with `useExisting`; own `ScheduleModule.forRoot()`.
- `src/infrastructure/database/database.module.ts` — remove scheduler initialization.
- `src/infrastructure/jwt/jwt.interface.ts` and `custom-jwt.service.ts` — include and validate the existing `SystemRoleEnum` claim for newly issued access tokens.
- `src/modules/auth/guards/access-token.guard.ts` — propagate the validated role claim into `request.user`.
- `src/common/guards/roles.guard.ts` and `src/common/decorators/roles.decorator.ts` — use handler/class metadata correctly and preserve opt-in semantics.
- Focused module graph, access-token guard, and role guard tests.

### Out of scope

- `AuthService` decomposition — Phase 4.
- Session maintenance or revocation changes — Phase 4.
- Adding admin controllers, role-management endpoints, or seeding roles; these are product work.
- Registering `RolesGuard` globally. It is opt-in via `@UseGuards(RolesGuard)` on controllers that declare `@Roles(...)`.
- Any OTP lifecycle script, key, status, cooldown, or retry behavior. The single owner is `docs/refactors/refactor-otp-lifecycle.md`, which is absent in this checkout; restore it before planning OTP lifecycle work.
- Redis Cluster support or cluster-specific throttler key hashing. The app uses a standalone ioredis client, so Cluster support is excluded.

## 3. Identified Issues

### MOD-01 — Global guards are registered inside `AuthModule`

- **Severity:** Medium
- **Location:** `src/modules/auth/auth.module.ts` — `APP_GUARD` providers for `CookieCsrfGuard` and `AccessTokenGuard`.
- **Problem:** Importing `AuthModule` to reuse an auth provider also installs guards on every route in the importing application.
- **Technical reasoning:** Global request policy belongs to the composition root. The current placement works in this application but leaks policy ownership to any consumer that imports the feature module.
- **Recommended solution:** Keep the guards as `AuthModule` providers, export them, and register them once in `AppModule` using `useExisting`. Do not change their order or behavior.

### MOD-02 — Scheduler lifecycle is owned by the database module

- **Severity:** Medium
- **Location:** `src/infrastructure/database/database.module.ts` imports `ScheduleModule.forRoot()`; scheduled session maintenance is implemented in `SessionsService`.
- **Problem:** Importing the database module for a script or isolated feature also initializes the scheduler, despite scheduling not being a database responsibility.
- **Technical reasoning:** Lifecycle ownership should follow the application composition boundary. The explicit `DatabaseModule` import in `AuthModule` is still required for `TransactionService`; do not remove it or make the module global just to reduce imports.
- **Recommended solution:** Move `ScheduleModule.forRoot()` to `AppModule.imports`, remove it from `DatabaseModule`, and add a module-graph test that verifies the application module registers the scheduler once.

### AUTHZ-01 — Existing role guard cannot enforce roles correctly

- **Severity:** High (latent; no current route uses `@Roles`)
- **Location:** `src/common/guards/roles.guard.ts`, `src/common/decorators/roles.decorator.ts`, `src/common/types/authenticated-user.model.ts`, `src/modules/auth/guards/access-token.guard.ts`, and `src/infrastructure/jwt/custom-jwt.service.ts`.
- **Problem:** The guard reads only handler metadata and returns `false` when no role metadata exists; class metadata is ignored, and mismatch is not consistently represented as forbidden. Access-token issuance and request context also need a validated role claim for a role-protected route to work.
- **Technical reasoning:** A guard with no applicable metadata should abstain by allowing the route to proceed to the other guards. Missing authentication remains `401`; an authenticated user with no matching role receives `403`. Keeping the guard opt-in avoids changing the behavior of routes that do not use role authorization.
- **Recommended solution:** Add the current `SystemRoleEnum` to newly issued access-token claims, validate it when present, and propagate it to `request.user`. Resolve metadata using handler then class via `getAllAndOverride`; return `true` when no role requirement exists; normalize one or many required roles; throw the existing application `401` when the user is absent and `403` on mismatch. Apply `@UseGuards(RolesGuard)` only to a route/controller that explicitly uses `@Roles(...)` in its own test fixture.

## 4. Proposed Changes

1. **MOD-01:** move the two `APP_GUARD` registrations to `AppModule`; keep provider construction and guard order unchanged.
2. **MOD-02:** move scheduler initialization to `AppModule`; retain the explicit `DatabaseModule` import in `AuthModule`.
3. **AUTHZ-01:** propagate and validate the role claim; correct handler/class metadata lookup and `401`/`403` semantics; cover opt-in use with focused tests.

Do not modify OTP or throttler Redis key/script behavior in this phase.

## 5. Before & After Examples

### MOD-01 — guard ownership

Before (`AuthModule`):

```ts
providers: [
  CookieCsrfGuard,
  AccessTokenGuard,
  { provide: APP_GUARD, useExisting: CookieCsrfGuard },
  { provide: APP_GUARD, useExisting: AccessTokenGuard },
],
```

After (`AuthModule` and `AppModule`):

```ts
// AuthModule keeps and exports the guard providers.
exports: [AuthService, CookieCsrfGuard, AccessTokenGuard],

// AppModule owns application-wide registration.
providers: [
  { provide: APP_GUARD, useExisting: CookieCsrfGuard },
  { provide: APP_GUARD, useExisting: AccessTokenGuard },
],
```

### MOD-02 — scheduler ownership

Before:

```ts
// DatabaseModule
imports: [ScheduleModule.forRoot(), TypeOrmModule.forRootAsync(/* ... */)],
```

After:

```ts
// AppModule
imports: [ScheduleModule.forRoot(), DatabaseModule, AuthModule /* ... */],

// DatabaseModule
imports: [TypeOrmModule.forRootAsync(/* ... */)],
```

### AUTHZ-01 — opt-in role guard

Before:

```ts
const roles = this.reflector.get(Roles, context.getHandler());
if (!roles || roles.length === 0) return false;
```

After:

```ts
const required = this.reflector.getAllAndOverride<
  SystemRoleEnum[] | SystemRoleEnum | undefined
>(Roles, [context.getHandler(), context.getClass()]);
if (required === undefined) return true;

const allowed = Array.isArray(required) ? required : [required];
if (allowed.length === 0) return true;

const user = context.switchToHttp().getRequest<FastifyRequest>().user;
if (!user) throw AppException.unauthorized();
if (!user.role || !allowed.includes(user.role)) {
  throw AppException.forbidden();
}
return true;
```

Access-token issuance adds the authenticated user's current enum role, and `AccessTokenGuard` copies the validated claim into `request.user`. Role protection remains explicit:

```ts
@Controller('role-guard-test')
@UseGuards(RolesGuard)
class RoleGuardTestController {
  @Get()
  @Roles(SystemRoleEnum.ADMIN)
  handler() {}
}
```

## 6. Dependencies

- Phase 1's typed JWT error contract is used when rejecting malformed role claims.
- Phase 2's validated configuration remains the source of runtime settings; this phase does not add environment variables.
- Phase 4's `SessionsService` maintenance extraction depends on the scheduler being initialized at the application root.
- The absent OTP lifecycle owner document is not a dependency for this phase because OTP internals are excluded.

## 7. Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Moving `APP_GUARD` changes provider visibility or ordering | Low | High | Use `useExisting`, export the existing providers, and test the composed `AppModule` graph and request guard order. |
| Scheduler initializes twice or not at all | Low | Medium | Search for all `ScheduleModule.forRoot()` occurrences and assert exactly one application registration. |
| Existing access tokens lack a role claim | Medium | Medium | Validate the claim when present; role-protected routes deny missing roles. Document that a user may need a new token before using a newly role-protected route. |
| A role change remains stale in an already-issued token | Medium | Medium | Role claims remain bounded by the access-token lifetime; immediate changes require the existing session revocation path, not a new authorization subsystem. |
| Guard behavior changes routes without role metadata | Low | High | Keep the guard opt-in and test that absent metadata returns `true`. |
| Scope expands into a permissions framework | Low | Medium | Use only the existing `SystemRoleEnum` and decorator; no policy engine, permissions table, or global role guard. |

## 8. Validation Checklist

### Module lifecycle

- [x] `rg "ScheduleModule\\.forRoot" src/` shows exactly one occurrence in `AppModule`.
- [x] `AuthModule` has no `APP_GUARD` registration and exports the existing guard providers.
- [x] `AppModule` registers exactly one binding for each global guard in the existing order.
- [x] `AuthModule` retains its explicit `DatabaseModule` import for `TransactionService`.
- [x] A module-graph integration test verifies the scheduler resolves and global guards are registered through `AppModule`.

### Role authorization

- [x] No role metadata → `RolesGuard` allows the request to continue.
- [x] Matching handler-level and class-level role metadata → allow.
- [x] Missing authenticated user → `401`; authenticated user with missing/mismatched role → `403`.
- [x] Unknown role claim is rejected; a valid current `SystemRoleEnum` claim reaches `request.user`; legacy role-less tokens remain valid.
- [x] No current product controller gains role restrictions as a side effect; role HTTP coverage uses test-only controllers.

### Regression

- [x] Existing public routes, cookie-CSRF behavior, and access-token validation remain unchanged.
- [x] No OTP lifecycle scripts, keys, service methods, or enums are modified by this phase.
- [x] `npm run build`, `npm test`, and module/auth integration tests pass.

## 9. Acceptance Criteria

- [x] `AppModule` is the single owner of global guards and scheduler initialization.
- [x] Feature-module imports no longer install global request policy.
- [x] The existing enum-based role guard supports handler and class metadata, abstains without metadata, and distinguishes unauthenticated (`401`) from unauthorized (`403`).
- [x] Role claims are validated and propagated without introducing a permissions abstraction or changing routes that do not opt in.
- [x] The OTP lifecycle remains owned exclusively by its dedicated document; Redis Cluster support remains excluded.
- [x] The focused module, guard, build, and test checks pass.
