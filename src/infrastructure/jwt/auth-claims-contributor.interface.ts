import type { SystemRoleEnum } from '@common/enums/roles.enum.js';

export const AUTH_CLAIMS_CONTRIBUTOR = Symbol('AUTH_CLAIMS_CONTRIBUTOR');

export interface AuthClaimsContext {
  readonly userId: string;
  readonly sessionId: string;
  readonly role: SystemRoleEnum;
}

/**
 * Optional extension seam for downstream multi-tenant or product clones to
 * attach custom claims (e.g. `orgId`, `tenantRole`) to issued access tokens
 * without modifying core IAM services. Reserved JWT/IAM claims (`sub`, `sid`,
 * `role`, `jti`, `iss`, `aud`, `iat`, `exp`) are always preserved by
 * `CustomJwtService`.
 */
export interface IAuthClaimsContributor {
  contributeClaims(
    context: AuthClaimsContext,
  ): Promise<Record<string, unknown>> | Record<string, unknown>;
}
