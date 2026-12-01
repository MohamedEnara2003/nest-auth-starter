import type { EnvConfig } from '@config/env.schema.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import {
  AUTH_CLAIMS_CONTRIBUTOR,
  type IAuthClaimsContributor,
} from './auth-claims-contributor.interface.js';
import type {
  AccessTokenResult,
  IssueAccessTokenInput,
  JwtAccessTokenClaims,
  JwtAccessTokenPayload,
} from './jwt.interface.js';
import { isJwtAccessTokenPayload } from './utils/jwt.utils.js';
import {
  JWT_ACCESS_TTL_SECONDS,
  JWT_ALGORITHM,
  JWT_FUTURE_IAT_SKEW_SECONDS,
} from './jwt.constants.js';


/**
 * Secret, algorithm, issuer, audience and expiry come from the JwtModule options
 * (see jwt.config.ts). This service only adds the per-token claims.
 */
@Injectable()
export class CustomJwtService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly config: ConfigService<EnvConfig, true>,
    @Optional()
    @Inject(AUTH_CLAIMS_CONTRIBUTOR)
    private readonly claimsContributor?: IAuthClaimsContributor,
  ) {}

  // ---------- Issue ----------

  async issueAccessToken(
    input: IssueAccessTokenInput,
  ): Promise<AccessTokenResult> {
    const jti = randomUUID();
    const contributed = this.claimsContributor
      ? await this.claimsContributor.contributeClaims({
          userId: input.userId,
          sessionId: input.sessionId,
          role: input.role,
        })
      : undefined;
    const token = await this.signAccessToken(
      {
        ...contributed,
        sub: input.userId,
        sid: input.sessionId,
        role: input.role,
      },
      jti,
    );

    const { exp } = this.readTimes(token);
    return {
      token,
      jti,
      expiresAt: new Date(exp * 1000),
    };
  }

  signAccessToken(
    payload: JwtAccessTokenClaims,
    jti = randomUUID(),
    expiresAt?: Date,
  ): Promise<string> {
    const ttl = expiresAt
      ? Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000))
      : JWT_ACCESS_TTL_SECONDS;
    return this.jwtService.signAsync(payload, {
      jwtid: jti,
      expiresIn: ttl,
    });
  }

  // ---------- Verify ----------

  async verifyAccessToken(token: string): Promise<JwtAccessTokenPayload> {
    let payload: object;
    const decoded = this.jwtService.decode(token, { complete: true });
    const kid =
      decoded && typeof decoded === 'object'
        ? (decoded as { header?: { kid?: unknown } }).header?.kid
        : undefined;
    if (typeof kid !== 'string' || kid.length === 0) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }
    const currentKid = this.config.getOrThrow('JWT_KID', { infer: true });
    let verifyKey: string | undefined;
    if (kid === currentKid) {
      verifyKey = this.config.getOrThrow('JWT_PUBLIC_KEY_PEM', { infer: true });
    } else {
      const previousKeys = JSON.parse(
        this.config.getOrThrow('JWT_PREVIOUS_PUBLIC_KEYS', { infer: true }),
      ) as Record<string, unknown>;
      verifyKey =
        typeof previousKeys[kid] === 'string' ? previousKeys[kid] : undefined;
    }
    if (!verifyKey) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }
    try {
      payload = await this.jwtService.verifyAsync<object>(token, {
        algorithms: [JWT_ALGORITHM],
        issuer: this.config.getOrThrow('JWT_ISSUER', { infer: true }),
        audience: this.config.getOrThrow('JWT_AUDIENCE', { infer: true }),
        publicKey: verifyKey,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'TokenExpiredError') {
        throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_EXPIRED);
      }
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }

    if (!isJwtAccessTokenPayload(payload)) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }
    const now = Math.floor(Date.now() / 1000);
    if (
      payload.exp - payload.iat > JWT_ACCESS_TTL_SECONDS ||
      payload.iat > now + JWT_FUTURE_IAT_SKEW_SECONDS
    ) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }
    return payload;
  }

  // ---------- Internals ----------

  /** Reads exp/iat from a token this service has just signed (safe: we created it). */
  private readTimes(token: string): { exp: number; iat: number } {
    const decoded = this.jwtService.decode<{ exp?: number; iat?: number }>(
      token,
    );
    if (typeof decoded?.exp !== 'number' || typeof decoded.iat !== 'number') {
      throw new Error('Signed token is missing exp/iat');
    }
    return { exp: decoded.exp, iat: decoded.iat };
  }
}
