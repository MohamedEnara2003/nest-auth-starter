import { AppLogger } from '@common/logger/logger.service.js';
import type { SupportedLanguage } from '@common/types/i18n.type.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import { hashMailRecipient } from '@infrastructure/mail/utils/mail-recipient-hash.util.js';
import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { UserStatus } from '../enums/user-status.enum.js';

interface PendingLegacyResetRow {
  userId: string;
  email: string;
  displayName: string | null;
  locale: string;
  status: UserStatus;
}

const DEFAULT_BATCH_SIZE = 100;

@Injectable()
export class LegacyTwoFactorResetNotifier implements OnApplicationBootstrap {
  private draining = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly mailProducer: MailProducer,
    private readonly logger: AppLogger,
  ) {}

  onApplicationBootstrap(): void {
    void this.drainNotices().catch((error: unknown) => {
      this.logger.error(
        'Initial legacy 2FA reset notice drain failed',
        error instanceof Error ? error.stack : undefined,
      );
    });
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async scheduledDrain(): Promise<void> {
    try {
      await this.drainNotices();
    } catch (error) {
      this.logger.error(
        'Scheduled legacy 2FA reset notice drain failed',
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  async drainNotices(batchSize = DEFAULT_BATCH_SIZE): Promise<number> {
    if (this.draining) return 0;
    this.draining = true;

    try {
      if (!(await this.noticeTableExists())) {
        return 0;
      }

      let totalProcessed = 0;
      for (;;) {
        const processed = await this.drainBatch(batchSize);
        totalProcessed += processed;
        if (processed < batchSize) {
          return totalProcessed;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private async drainBatch(batchSize: number): Promise<number> {
    return this.dataSource.transaction(async (entityManager) => {
      const rows = (await entityManager.query(
        `SELECT n."user_id" AS "userId",
                u."email" AS "email",
                u."display_name" AS "displayName",
                u."locale" AS "locale",
                u."status" AS "status"
         FROM "two_factor_legacy_reset_notices" n
         INNER JOIN "users" u ON u."id" = n."user_id"
         WHERE n."notified_at" IS NULL
         ORDER BY n."reset_at" ASC, n."user_id" ASC
         LIMIT $1
         FOR UPDATE OF n SKIP LOCKED`,
        [batchSize],
      )) as PendingLegacyResetRow[];

      if (rows.length === 0) return 0;

      const handledUserIds: string[] = [];
      for (const row of rows) {
        if (row.status !== UserStatus.ACTIVE) {
          handledUserIds.push(row.userId);
          continue;
        }

        try {
          await this.mailProducer.enqueueTwoFactorNotice({
            email: row.email,
            userName: row.displayName ?? undefined,
            variant: 'legacy_reset',
            lang: row.locale as SupportedLanguage,
            jobId: `legacy-reset:${row.userId}`,
          });
          handledUserIds.push(row.userId);
        } catch (error) {
          this.logger.securityEvent(
            'users.legacy_two_factor_reset_notice_failed',
            {
              userId: row.userId,
              recipientHash: hashMailRecipient(row.email),
              reason: error instanceof Error ? error.name : 'unknown',
            },
            'error',
          );
        }
      }

      if (handledUserIds.length > 0) {
        await entityManager.query(
          `UPDATE "two_factor_legacy_reset_notices"
           SET "notified_at" = now()
           WHERE "user_id" = ANY($1::uuid[])`,
          [handledUserIds],
        );
      }

      return rows.length;
    });
  }

  private async noticeTableExists(): Promise<boolean> {
    const result = (await this.dataSource.query(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = current_schema()
           AND table_name = 'two_factor_legacy_reset_notices'
       ) AS "exists"`,
    )) as Array<{ exists: boolean }>;
    return Boolean(result[0]?.exists);
  }
}
