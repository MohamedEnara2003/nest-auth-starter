import type { SystemRoleEnum } from '@common/enums/roles.enum.js';

/** Registered claims added by the signer / checked by the verifier. */
export interface JwtRegisteredClaims {
  readonly iat: number;
  readonly exp: number;
  readonly iss: string;
  readonly aud: string | readonly string[];
  readonly jti: string;
}

/** Application claims included in access tokens. */
export interface JwtAccessTokenClaims {
  /** users.id */
  readonly sub: string;
  /** user_sessions.id */
  readonly sid: string;
  /** Optional only for access tokens issued before role claims were added. */
  readonly role?: SystemRoleEnum;
}

/** Complete verified access-token payload. Refresh tokens remain opaque. */
export type JwtAccessTokenPayload = JwtAccessTokenClaims & JwtRegisteredClaims;

export interface IssueAccessTokenInput {
  readonly userId: string;
  readonly sessionId: string;
  readonly role: SystemRoleEnum;
}

export interface AccessTokenResult {
  readonly token: string;
  readonly jti: string;
  readonly expiresAt: Date;
}
