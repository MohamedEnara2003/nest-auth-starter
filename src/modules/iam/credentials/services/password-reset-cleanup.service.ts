import { Inject, Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Redis } from 'ioredis';
import { ConfigService } from '@nestjs/config';
import { AppLogger } from '@common/logger/logger.service.js';
import { REDIS_CLIENT, REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { PasswordResetTokenRepository } from '../repositories/password-reset-token.repository.js';

const CLEANUP_LOCK_SECONDS = 3600;
const RETENTION_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class PasswordResetCleanupService {
  constructor(
    private readonly resetTokens: PasswordResetTokenRepository,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly config: ConfigService,
    private readonly logger: AppLogger,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async cleanup(): Promise<void> {
    try {
      const acquired = await this.redis.set(
        `${REDIS_PREFIXES.AUTH}:lock:cron:password-reset-cleanup`,
        '1',
        'EX',
        CLEANUP_LOCK_SECONDS,
        'NX',
      );
      if (acquired !== 'OK') return;

      const retentionDays = this.config.getOrThrow<number>(
        'PASSWORD_RESET_RETENTION_DAYS',
        { infer: true },
      );
      await this.resetTokens.pruneOlderThan(
        new Date(Date.now() - retentionDays * RETENTION_MS),
      );
    } catch (error) {
      this.logger.error(
        'Expired password reset token cleanup failed',
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
