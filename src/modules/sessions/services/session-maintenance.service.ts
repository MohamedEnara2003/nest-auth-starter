import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { LessThanOrEqual } from 'typeorm';
import { AppLogger } from '@common/logger/logger.service.js';
import { SessionRepository } from '../repositories/session.repository.js';
import { UserSessionEntity } from '../entities/user-session.entity.js';
import { SessionRevocationWriter } from './session-revocation-writer.service.js';

@Injectable()
export class SessionMaintenanceService {
  constructor(
    private readonly sessionRepo: SessionRepository,
    private readonly revocationWriter: SessionRevocationWriter,
    private readonly logger: AppLogger,
    private readonly config: ConfigService,
  ) {}

  async reconcileAuthState(): Promise<void> {
    const now = new Date();
    let lastId: string | undefined;
    for (;;) {
      const query = this.sessionRepo
        .createQueryBuilder('session')
        .where(
          'session.revokedAt IS NOT NULL OR session.expiresAt <= :now OR session.absoluteExpiresAt <= :now',
          { now },
        )
        .orderBy('session.id', 'ASC')
        .take(100);
      if (lastId) query.andWhere('session.id > :lastId', { lastId });
      const sessions = await query.getMany();
      if (sessions.length === 0) return;
      await this.revocationWriter.revokeMany(
        sessions.map(({ id }) => id),
      );
      lastId = sessions[sessions.length - 1].id;
      if (sessions.length < 100) return;
    }
  }

  async cleanupExpiredSessions(): Promise<void> {
    const retentionDays = this.config.getOrThrow<number>(
      'SESSION_RETENTION_DAYS',
    );
    const cutoff = new Date(Date.now() - retentionDays * 86400_000);
    for (;;) {
      const sessions = await this.sessionRepo.find({
        where: [
          { expiresAt: LessThanOrEqual(cutoff) },
          { absoluteExpiresAt: LessThanOrEqual(cutoff) },
          { revokedAt: LessThanOrEqual(cutoff) },
        ],
        take: 100,
        order: { createdAt: 'ASC' },
      });
      if (sessions.length === 0) return;

      const sessionIds = sessions.map(({ id }) => id);
      await this.sessionRepo
        .createQueryBuilder()
        .delete()
        .from(UserSessionEntity)
        .whereInIds(sessionIds)
        .execute();
      await this.revocationWriter.revokeMany(sessionIds);
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async scheduledAuthStateReconciliation(): Promise<void> {
    try {
      await this.reconcileAuthState();
    } catch (error) {
      this.logger.error(
        'Session auth-state reconciliation failed',
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async scheduledSessionCleanup(): Promise<void> {
    try {
      await this.cleanupExpiredSessions();
    } catch (error) {
      this.logger.error(
        'Expired session cleanup failed',
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
