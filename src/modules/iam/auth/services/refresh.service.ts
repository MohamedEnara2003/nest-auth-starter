import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { EnvConfig } from '@config/env.schema.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { CustomJwtService } from '@infrastructure/jwt/custom-jwt.service.js';
import { AuthSessionIssuer } from '@modules/iam/auth/services/auth-session-issuer.service.js';
import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { UsersService } from '@modules/iam/users/users.service.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditService } from '@modules/iam/auth-audit/services/auth-audit.service.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyReply } from 'fastify';
import { randomBytes } from 'node:crypto';
import type { SessionTokenResult } from '../interfaces/auth-session.interface.js';

@Injectable()
export class RefreshService {
  constructor(
    private readonly cookieService: CookieService,
    private readonly sessionsService: SessionsService,
    private readonly usersService: UsersService,
    private readonly pepperService: PepperService,
    private readonly jwt: CustomJwtService,
    private readonly transactionService: TransactionService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly authState: AuthStateService,
    private readonly authSessionIssuer: AuthSessionIssuer,
    private readonly logger: AppLogger,
    private readonly authAudit: AuthAuditService,
  ) {}

  async refresh(reply: FastifyReply): Promise<SessionTokenResult> {
    const cookieName = this.config.getOrThrow('COOKIE_NAME', { infer: true });
    const opaqueToken = this.cookieService.get(reply.request, cookieName);
    const tokenParts = opaqueToken?.split('.');
    if (
      !tokenParts ||
      tokenParts.length !== 2 ||
      !/^[A-Za-z0-9_-]{16,64}$/.test(tokenParts[0]) ||
      !/^[A-Za-z0-9_-]{32,64}$/.test(tokenParts[1])
    ) {
      throw AppException.unauthorized(ErrorCode.AUTH_REFRESH_INVALID);
    }

    const [locator, presentedSecret] = tokenParts;
    const session = await this.sessionsService.findByRefreshLocator(locator);
    if (!session) {
      throw AppException.unauthorized(ErrorCode.AUTH_REFRESH_INVALID);
    }

    const now = new Date();
    const user = await this.usersService.findUserById(session.userId);
    if (
      session.revokedAt ||
      session.expiresAt.getTime() <= now.getTime() ||
      session.absoluteExpiresAt.getTime() <= now.getTime() ||
      !user ||
      user.status !== UserStatus.ACTIVE
    ) {
      throw AppException.unauthorized(ErrorCode.AUTH_REFRESH_INVALID);
    }

    const currentMatches = this.pepperService.verify(
      HashPurpose.REFRESH_TOKEN,
      presentedSecret,
      session.refreshTokenHash,
      session.pepperVersion,
    );
    if (!currentMatches) {
      const previousMatches =
        session.previousRefreshTokenHash !== null &&
        session.previousPepperVersion !== null &&
        this.pepperService.verify(
          HashPurpose.REFRESH_TOKEN,
          presentedSecret,
          session.previousRefreshTokenHash,
          session.previousPepperVersion,
        );
      if (!previousMatches) {
        throw AppException.unauthorized(ErrorCode.AUTH_REFRESH_INVALID);
      }

      const graceSeconds = this.config.getOrThrow('REUSE_GRACE_SECONDS', {
        infer: true,
      });
      if (
        session.rotatedAt &&
        now.getTime() - session.rotatedAt.getTime() <= graceSeconds * 1000
      ) {
        throw AppException.conflict(ErrorCode.AUTH_REFRESH_RACE);
      }

      await this.sessionsService.revokeSession(
        session.id,
        SessionRevokeReason.REUSE_DETECTED,
        session.userId,
      );
      await this.authAudit.recordBestEffort({
        eventType: AuthAuditEventType.REFRESH_TOKEN_REUSED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.CRITICAL,
        userId: session.userId,
        sessionId: session.id,
        failureReason: 'reuse_detected',
      });
      throw AppException.unauthorized(ErrorCode.AUTH_REFRESH_REUSED);
    }

    const nextSecret = randomBytes(32).toString('base64url');
    const nextHash = this.pepperService.hash(
      HashPurpose.REFRESH_TOKEN,
      nextSecret,
    );
    const idleTtl = this.parseDurationSeconds(
      this.config.getOrThrow('JWT_REFRESH_TOKEN_EXPIRES_IN', { infer: true }),
    );
    const idleExpiresAt = new Date(now.getTime() + idleTtl * 1000);
    const expiresAt =
      idleExpiresAt.getTime() < session.absoluteExpiresAt.getTime()
        ? idleExpiresAt
        : session.absoluteExpiresAt;

    const accessToken = await this.transactionService.runInTransaction(
      async (entityManager) => {
        const rotated = await this.sessionsService.rotateRefreshToken(
          {
            sessionId: session.id,
            currentHash: session.refreshTokenHash,
            currentPepperVersion: session.pepperVersion,
            nextHash: nextHash.hash,
            nextPepperVersion: nextHash.version,
            rotatedAt: now,
            expiresAt,
          },
          entityManager,
        );
        if (!rotated) {
          throw AppException.conflict(ErrorCode.AUTH_REFRESH_RACE);
        }
        return this.jwt.issueAccessToken({
          userId: session.userId,
          sessionId: session.id,
          role: user.role,
        });
      },
    );

    let activeStateWritten: boolean;
    try {
      activeStateWritten = await this.authSessionIssuer.activate(
        session.id,
        accessToken,
      );
    } catch {
      try {
        const restored = await this.sessionsService.restoreRefreshToken({
          sessionId: session.id,
          currentHash: nextHash.hash,
          rotatedAt: now,
          refreshTokenHash: session.refreshTokenHash,
          pepperVersion: session.pepperVersion,
          previousRefreshTokenHash: session.previousRefreshTokenHash,
          previousPepperVersion: session.previousPepperVersion,
          previousRotatedAt: session.rotatedAt,
          lastUsedAt: session.lastUsedAt,
          expiresAt: session.expiresAt,
        });
        if (!restored) {
          this.logger.error(
            'Refresh rotation recovery did not restore the previous database state',
            undefined,
            { sessionId: session.id },
          );
        }
      } catch (recoveryError) {
        this.logger.error(
          'Refresh rotation recovery failed; reconciliation is required',
          recoveryError instanceof Error ? recoveryError.stack : undefined,
          { sessionId: session.id },
        );
      }
      try {
        await this.authState.deleteActive(session.id);
      } catch (deleteError) {
        this.logger.error(
          'Failed to remove uncertain auth state after refresh rotation failure',
          deleteError instanceof Error ? deleteError.stack : undefined,
          { sessionId: session.id },
        );
      }
      throw AppException.serviceUnavailable();
    }
    if (!activeStateWritten) {
      await this.sessionsService.revokeSession(
        session.id,
        SessionRevokeReason.LOGOUT,
        session.userId,
      );
      throw AppException.unauthorized(ErrorCode.AUTH_REFRESH_INVALID);
    }

    this.cookieService.setRefreshToken(
      reply,
      `${locator}.${nextSecret}`,
      expiresAt,
    );
    return this.authSessionIssuer.toAccessTokenResponse(accessToken);
  }

  async logout(sessionId: string, reply: FastifyReply): Promise<void> {
    const userId = reply.request.user?.userId;
    await this.transactionService.runInTransaction(async (entityManager) => {
      await this.sessionsService.revokeSessionInTransaction(
        sessionId,
        SessionRevokeReason.LOGOUT,
        entityManager,
        userId,
      );
      await this.authAudit.recordInTransaction(
        {
          eventType: AuthAuditEventType.LOGOUT,
          outcome: AuthAuditOutcome.SUCCESS,
          severity: AuthAuditSeverity.INFO,
          userId: userId ?? null,
          sessionId,
          metadata: {},
        },
        entityManager,
      );
    });
    await this.sessionsService.writeRevocationState([sessionId]);
    this.cookieService.clearRefreshToken(reply);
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
