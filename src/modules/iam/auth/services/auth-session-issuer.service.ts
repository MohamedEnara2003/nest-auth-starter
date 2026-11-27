import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import type { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { EnvConfig } from '@config/env.schema.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { JWT_ACCESS_TTL_SECONDS } from '@infrastructure/jwt/jwt.constants.js';
import { CustomJwtService } from '@infrastructure/jwt/custom-jwt.service.js';
import { RedisUnavailableError } from '@infrastructure/redis/redis.errors.js';
import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyReply } from 'fastify';
import { randomBytes } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type {
  IssuedAccessToken,
  IssuedSession,
  SessionTokenResult,
  SessionFinalizationHooks,
} from '../interfaces/auth-session.interface.js';

@Injectable()
export class AuthSessionIssuer {
  constructor(
    private readonly sessionsService: SessionsService,
    private readonly jwt: CustomJwtService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly pepperService: PepperService,
    private readonly authState: AuthStateService,
    private readonly cookieService: CookieService,
    private readonly logger: AppLogger,
  ) {}

  async createSessionWithin(
    entityManager: EntityManager,
    user: { id: string; role: SystemRoleEnum },
    deviceInfo: IDeviceInfo,
  ): Promise<IssuedSession> {
    const refreshSecret = randomBytes(32).toString('base64url');
    const refreshLocator = randomBytes(16).toString('base64url');
    const refreshTokenHash = this.pepperService.hash(
      HashPurpose.REFRESH_TOKEN,
      refreshSecret,
    );
    const now = new Date();
    const idleTtl = this.parseDurationSeconds(
      this.config.getOrThrow('JWT_REFRESH_TOKEN_EXPIRES_IN', { infer: true }),
    );
    const absoluteTtl = this.parseDurationSeconds(
      this.config.getOrThrow('SESSION_ABSOLUTE_TTL', { infer: true }),
    );
    const absoluteExpiresAt = new Date(now.getTime() + absoluteTtl * 1000);
    const idleExpiresAt = new Date(now.getTime() + idleTtl * 1000);
    const session = await this.sessionsService.createSession(
      {
        userId: user.id,
        refreshTokenHash: refreshTokenHash.hash,
        refreshTokenLocator: refreshLocator,
        pepperVersion: refreshTokenHash.version,
        expiresAt:
          idleExpiresAt.getTime() < absoluteExpiresAt.getTime()
            ? idleExpiresAt
            : absoluteExpiresAt,
        absoluteExpiresAt,
        deviceInfo,
      },
      entityManager,
    );

    return {
      sessionId: session.id,
      sessionExpiresAt: session.expiresAt,
      refreshToken: `${refreshLocator}.${refreshSecret}`,
      accessToken: await this.jwt.issueAccessToken({
        userId: user.id,
        sessionId: session.id,
        role: user.role,
      }),
    };
  }

  async finalize(
    result: IssuedSession,
    reply: FastifyReply,
    hooks: SessionFinalizationHooks = {},
  ): Promise<SessionTokenResult> {
    try {
      await hooks.beforeActivation?.();
      const activeStateWritten = await this.activate(
        result.sessionId,
        result.accessToken,
      );
      if (!activeStateWritten) {
        throw AppException.unauthorized(
          ErrorCode.AUTH_SESSION_ACTIVATION_FAILED,
        );
      }
      await hooks.afterActivation?.();
      this.cookieService.setRefreshToken(
        reply,
        result.refreshToken,
        result.sessionExpiresAt,
      );
      await hooks.afterCookie?.();
    } catch (error) {
      await this.compensateSession(result.sessionId);
      if (error instanceof RedisUnavailableError) {
        throw AppException.serviceUnavailable();
      }
      throw error;
    }

    return this.toAccessTokenResponse(result.accessToken);
  }

  activate(
    sessionId: string,
    accessToken: Pick<IssuedAccessToken, 'jti' | 'expiresAt'>,
  ): Promise<boolean> {
    return this.authState.setActiveJtiUnlessRevoked(
      sessionId,
      accessToken.jti,
      Math.floor((accessToken.expiresAt.getTime() - Date.now()) / 1000),
    );
  }

  toAccessTokenResponse(token: Pick<IssuedAccessToken, 'token' | 'expiresAt'>): SessionTokenResult {
    return {
      accessToken: token.token,
      expiresAt: token.expiresAt,
      expiresInSeconds: JWT_ACCESS_TTL_SECONDS,
    };
  }

  private async compensateSession(sessionId: string): Promise<void> {
    try {
      await this.sessionsService.revokeSession(
        sessionId,
        SessionRevokeReason.SUSPICIOUS_ACTIVITY,
      );
    } catch (error) {
      this.logger.error(
        'Failed to revoke session after auth session finalization failure',
        error instanceof Error ? error.stack : undefined,
        { sessionId },
      );
    }
  }

  private parseDurationSeconds(value: string): number {
    if (/^\d+$/.test(value)) return Number(value);
    const match = /^(\d+)([smhd])$/.exec(value);
    if (!match) throw new Error(`Invalid duration: ${value}`);
    const amount = Number(match[1]);
    const unit = match[2];
    const multiplier =
      unit === 's' ? 1 : unit === 'm' ? 60 : unit === 'h' ? 3600 : 86400;
    return amount * multiplier;
  }
}
