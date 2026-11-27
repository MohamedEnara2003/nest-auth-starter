import { Injectable } from '@nestjs/common';
import { SessionRepository } from './repositories/session.repository.js';
import { EntityManager, IsNull, MoreThan } from 'typeorm';
import { UserSessionEntity } from './entities/user-session.entity.js';
import { SessionRevokeReason } from './enums/session-revoke-reason.enum.js';
import { SessionRevocationWriter } from './services/session-revocation-writer.service.js';
import { parseUserAgent } from '@common/helpers/agent-info.helper.js';
import { maskIpAddress } from '@common/utils/ip.util.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditService } from '@modules/iam/auth-audit/services/auth-audit.service.js';
import type { SessionProjection } from './interfaces/session-projection.interface.js';
import type {
  CreateSessionParams,
  RotateRefreshTokenParams,
  RestoreRefreshTokenParams,
} from './interfaces/session.interface.js';

@Injectable()
export class SessionsService {
  constructor(
    private readonly sessionRepo: SessionRepository,
    private readonly revocationWriter: SessionRevocationWriter,
    private readonly transactions: TransactionService,
    private readonly authAudit: AuthAuditService,
  ) {}

  async createSession(
    params: CreateSessionParams,
    entityManager: EntityManager,
  ): Promise<UserSessionEntity> {
    const {
      userId,
      refreshTokenHash,
      refreshTokenLocator,
      pepperVersion,
      expiresAt,
      absoluteExpiresAt,
      deviceInfo,
    } = params;

    return this.sessionRepo.save(
      {
        userId,
        refreshTokenHash,
        refreshTokenLocator,
        pepperVersion,
        expiresAt,
        absoluteExpiresAt,
        ipAddress: deviceInfo.ipAddress,
        userAgent: deviceInfo.userAgent,
        deviceId: deviceInfo.deviceId ?? null,
      },
      entityManager,
    );
  }

  findByRefreshLocator(locator: string): Promise<UserSessionEntity | null> {
    return this.sessionRepo.findOne({
      where: { refreshTokenLocator: locator },
    });
  }

  async listActiveForUser(
    userId: string,
    currentSessionId: string,
  ): Promise<SessionProjection[]> {
    const sessions = await this.sessionRepo.find({
      select: {
        id: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
      },
      where: {
        userId,
        revokedAt: IsNull(),
        expiresAt: MoreThan(new Date()),
      },
      order: { createdAt: 'DESC' },
    });

    return sessions.map((session) => ({
      id: session.id,
      isCurrent: session.id === currentSessionId,
      ipAddress: maskIpAddress(session.ipAddress),
      deviceInfo: parseUserAgent(session.userAgent),
      createdAt: session.createdAt,
      lastUsedAt: session.lastUsedAt,
      expiresAt: session.expiresAt,
    }));
  }

  /**
   * Revokes the oldest active sessions beyond `maxActive`, keeping the limit
   * enforced through the standard DB-then-Redis revocation path.
   */
  async enforceActiveSessionLimit(
    userId: string,
    maxActive: number,
  ): Promise<string[]> {
    const active = await this.sessionRepo.find({
      select: { id: true },
      where: { userId, revokedAt: IsNull() },
      order: { createdAt: 'ASC' },
    });
    const overflow = active.slice(0, Math.max(0, active.length - maxActive));
    for (const { id } of overflow) {
      await this.revokeSession(
        id,
        SessionRevokeReason.MAX_SESSIONS_EXCEEDED,
        userId,
      );
    }
    return overflow.map(({ id }) => id);
  }

  async lockUserSessions(
    userId: string,
    entityManager: EntityManager,
  ): Promise<void> {
    await entityManager.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
      userId,
    ]);
  }

  async enforceActiveSessionLimitInTransaction(
    userId: string,
    maxActive: number,
    entityManager: EntityManager,
  ): Promise<string[]> {
    const active = await this.sessionRepo.find(
      {
        select: { id: true },
        where: { userId, revokedAt: IsNull() },
        order: { createdAt: 'ASC' },
      },
      entityManager,
    );
    const overflow = active.slice(0, Math.max(0, active.length - maxActive));
    if (overflow.length > 0) {
      await this.sessionRepo.update(
        overflow.map(({ id }) => id),
        {
          revokedAt: new Date(),
          revokeReason: SessionRevokeReason.MAX_SESSIONS_EXCEEDED,
          revokedBy: userId,
        },
        entityManager,
      );
    }
    return overflow.map(({ id }) => id);
  }

  async rotateRefreshToken(
    params: RotateRefreshTokenParams,
    entityManager: EntityManager,
  ): Promise<boolean> {
    const result = await this.sessionRepo
      .createQueryBuilder(undefined, entityManager)
      .update(UserSessionEntity)
      .set({
        previousRefreshTokenHash: params.currentHash,
        previousPepperVersion: params.currentPepperVersion,
        refreshTokenHash: params.nextHash,
        pepperVersion: params.nextPepperVersion,
        rotatedAt: params.rotatedAt,
        expiresAt: params.expiresAt,
        lastUsedAt: params.rotatedAt,
      })
      .where(
        '"id" = :sessionId AND "refresh_token_hash" = :currentHash AND "revoked_at" IS NULL',
        {
          sessionId: params.sessionId,
          currentHash: params.currentHash,
        },
      )
      .execute();
    return result.affected === 1;
  }

  async restoreRefreshToken(
    params: RestoreRefreshTokenParams,
  ): Promise<boolean> {
    const result = await this.sessionRepo
      .createQueryBuilder()
      .update(UserSessionEntity)
      .set({
        refreshTokenHash: params.refreshTokenHash,
        pepperVersion: params.pepperVersion,
        previousRefreshTokenHash: params.previousRefreshTokenHash,
        previousPepperVersion: params.previousPepperVersion,
        rotatedAt: params.previousRotatedAt,
        lastUsedAt: params.lastUsedAt,
        expiresAt: params.expiresAt,
      })
      .where(
        '"id" = :sessionId AND "refresh_token_hash" = :currentHash AND "rotated_at" = :rotatedAt AND "revoked_at" IS NULL',
        {
          sessionId: params.sessionId,
          currentHash: params.currentHash,
          rotatedAt: params.rotatedAt,
        },
      )
      .execute();
    return result.affected === 1;
  }

  async revokeSessionInTransaction(
    sessionId: string,
    reason: SessionRevokeReason,
    entityManager: EntityManager,
    revokedBy?: string,
  ): Promise<void> {
    await this.sessionRepo.update(
      { id: sessionId, revokedAt: IsNull() },
      {
        revokedAt: new Date(),
        revokeReason: reason,
        revokedBy: revokedBy ?? null,
      },
      entityManager,
    );
  }

  async revokeSession(
    sessionId: string,
    reason: SessionRevokeReason,
    revokedBy?: string,
  ): Promise<void> {
    await this.sessionRepo.update(
      { id: sessionId, revokedAt: IsNull() },
      {
        revokedAt: new Date(),
        revokeReason: reason,
        revokedBy: revokedBy ?? null,
      },
    );
    await this.revocationWriter.revokeMany([sessionId]);
  }

  async revokeSessionForUser(
    sessionId: string,
    userId: string,
    reason: SessionRevokeReason,
  ): Promise<boolean> {
    const revoked = await this.transactions.runInTransaction(
      async (entityManager) => {
        const session = await this.sessionRepo.findOne(
          { where: { id: sessionId, userId } },
          entityManager,
        );
        if (!session) return false;
        await this.revokeSessionInTransaction(
          sessionId,
          reason,
          entityManager,
          userId,
        );
        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.SESSION_REVOKED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.INFO,
            userId,
            sessionId,
            metadata: { revokeReason: reason },
          },
          entityManager,
        );
        return true;
      },
    );
    if (!revoked) return false;
    await this.revocationWriter.revokeMany([sessionId]);
    return true;
  }

  async revokeAllForUser(
    userId: string,
    exceptSessionId?: string,
    revokedBy: string | null = null,
  ): Promise<void> {
    const sessionIds = await this.transactions.runInTransaction(
      async (entityManager) => {
        const query = this.sessionRepo
          .createQueryBuilder(undefined, entityManager)
          .update(UserSessionEntity)
          .set({
            revokedAt: new Date(),
            revokeReason: SessionRevokeReason.LOGOUT_ALL,
            revokedBy,
          })
          .where('"user_id" = :userId AND "revoked_at" IS NULL', { userId });
        if (exceptSessionId) {
          query.andWhere('"id" <> :exceptSessionId', { exceptSessionId });
        }

        const result = await query.returning('id').execute();
        const ids = (result.raw as Array<{ id: string }>).map(({ id }) => id);
        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.SESSIONS_REVOKED_ALL,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.WARN,
            userId,
            actorId: revokedBy,
            sessionId: exceptSessionId ?? null,
            metadata: {
              exceptCurrent: Boolean(exceptSessionId),
              revokedSessionCount: ids.length,
            },
          },
          entityManager,
        );
        return ids;
      },
    );
    await this.revocationWriter.revokeMany(sessionIds);
  }

  async revokeUserSessionsInTransaction(
    userId: string,
    reason: SessionRevokeReason,
    entityManager: EntityManager,
    exceptSessionId?: string,
  ): Promise<string[]> {
    const query = this.sessionRepo
      .createQueryBuilder(undefined, entityManager)
      .update(UserSessionEntity)
      .set({
        revokedAt: new Date(),
        revokeReason: reason,
        revokedBy: userId,
      })
      .where('"user_id" = :userId AND "revoked_at" IS NULL', { userId });
    if (exceptSessionId) {
      query.andWhere('"id" <> :exceptSessionId', { exceptSessionId });
    }

    const result = await query.returning('id').execute();
    return (result.raw as Array<{ id: string }>).map(({ id }) => id);
  }

  writeRevocationState(sessionIds: readonly string[]): Promise<void> {
    return this.revocationWriter.revokeMany(sessionIds);
  }
}
