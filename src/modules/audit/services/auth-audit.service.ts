import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Redis } from 'ioredis';
import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { RequestContextService } from '@common/context/request-context.service.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { LogContext } from '@common/logger/logger.types.js';
import type { EnvConfig } from '@config/env.schema.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import {
  buildRedisKey,
  REDIS_CLIENT,
  REDIS_PREFIXES,
} from '@infrastructure/redis/constants/redis.constants.js';
import {
  AUDIT_LOGIN_FAILED_DEDUPE_TTL_SECONDS,
  AUDIT_LOGIN_FAILED_LOCAL_LRU_MAX,
} from '../constants/audit.constants.js';
import type { AuthAuditLogEntity } from '../entities/auth-audit-log.entity.js';
import { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '../enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '../enums/auth-audit-severity.enum.js';
import {
  AUDIT_RECORD_EVENT,
  type AuditRecordEventPayload,
} from '../events/auth-audit.event.js';
import type {
  AppendAuthAuditLogInput,
  RecordAuditEventParams,
} from '../interfaces/auth-audit.interface.js';
import { AuthAuditLogRepository } from '../repositories/auth-audit-log.repository.js';
import { AuditContextEnricher } from './audit-context-enricher.service.js';
import { AuditMetadataSanitizer } from './audit-metadata-sanitizer.service.js';

@Injectable()
export class AuthAuditService {
  private readonly localDedupeMap = new Map<string, number>();

  constructor(
    private readonly repo: AuthAuditLogRepository,
    private readonly sanitizer: AuditMetadataSanitizer,
    private readonly enricher: AuditContextEnricher,
    private readonly transactionService: TransactionService,
    private readonly requestContext: RequestContextService,
    private readonly eventEmitter: EventEmitter2,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly logger: AppLogger,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  async recordInTransaction<T extends AuthAuditEventType>(
    params: RecordAuditEventParams<T>,
    entityManager: EntityManager,
  ): Promise<AuthAuditLogEntity> {
    const sanitizedMetadata = this.sanitizer.sanitize(
      params.metadata as Record<string, unknown> | undefined,
      params.eventType,
    );
    const record = this.enricher.enrich(params, sanitizedMetadata);
    const inserted = await this.repo.append(record, entityManager);
    const clientRequestId =
      params.context?.clientRequestId ?? this.requestContext.getClientRequestId();

    this.transactionService.afterCommit(entityManager, () => {
      this.emitStructuredLog(record, clientRequestId ?? null);
    });

    return inserted;
  }

  async recordBestEffort<T extends AuthAuditEventType>(
    params: RecordAuditEventParams<T>,
  ): Promise<void> {
    if (this.requestContext.isInTransaction()) {
      const nodeEnv = this.config.get('NODE_ENV', { infer: true });
      if (nodeEnv !== 'production') {
        throw new Error(
          'AuthAuditService.recordBestEffort() must not be called inside an active database transaction; use emitPostTx() instead',
        );
      }

      this.logger.error(
        'recordBestEffort called inside active transaction; deferring via event bus',
        undefined,
        {
          event: 'audit.best_effort_inside_tx',
          eventType: params.eventType,
          requestId: this.requestContext.getRequestId(),
        },
      );
      const { context: explicitContext, ...rest } = params;
      const payload: AuditRecordEventPayload<T> = {
        params: rest,
        context: explicitContext ?? this.requestContext.get(),
      };
      this.eventEmitter.emit(AUDIT_RECORD_EVENT, payload);
      return;
    }

    const sanitizedMetadata = this.sanitizer.sanitize(
      params.metadata as Record<string, unknown> | undefined,
      params.eventType,
    );
    const record = this.enricher.enrich(params, sanitizedMetadata);
    const clientRequestId =
      params.context?.clientRequestId ?? this.requestContext.getClientRequestId();

    // Structured AppLogger line always emits (never deduped, even if DB writes are disabled).
    this.emitStructuredLog(record, clientRequestId ?? null);

    if (!this.config.get('AUDIT_LOG_ENABLED', { infer: true })) {
      return;
    }

    if (await this.shouldDeduplicateInDb(record)) {
      return;
    }

    try {
      await this.repo.append(record);
    } catch (error) {
      this.logger.securityEvent(
        'audit.write_failed',
        {
          eventType: record.eventType,
          requestId: record.requestId ?? undefined,
          reason: error instanceof Error ? error.name : 'UnknownError',
        },
        'error',
      );
    }
  }

  emitPostTx<T extends AuthAuditEventType>(
    params: Omit<RecordAuditEventParams<T>, 'context'>,
    entityManager?: EntityManager,
  ): void {
    const payload: AuditRecordEventPayload<T> = {
      params,
      context: this.requestContext.get(),
    };
    const emit = () => {
      this.eventEmitter.emit(AUDIT_RECORD_EVENT, payload);
    };

    if (entityManager) {
      this.transactionService.afterExit(entityManager, emit);
      return;
    }
    emit();
  }

  private emitStructuredLog(
    record: AppendAuthAuditLogInput,
    clientRequestId: string | null,
  ): void {
    const logOutcome: LogContext['outcome'] =
      record.outcome === AuthAuditOutcome.SUCCESS ? 'success' : 'failure';
    const context: LogContext = {
      requestId: record.requestId ?? undefined,
      ...(clientRequestId ? { clientRequestId } : {}),
      userId: record.userId,
      ...(record.actorId ? { actorId: record.actorId } : {}),
      ...(record.sessionId ? { sessionId: record.sessionId } : {}),
      outcome: logOutcome,
      auditOutcome: record.outcome,
      severity: record.severity,
      ...(record.ipAddress ? { ipAddress: record.ipAddress } : {}),
      ...(record.failureReason ? { failureReason: record.failureReason } : {}),
      ...record.metadata,
    };

    if (record.severity === AuthAuditSeverity.INFO) {
      this.logger.authEvent(`auth.${record.eventType}`, context);
      return;
    }

    const level =
      record.severity === AuthAuditSeverity.CRITICAL ? 'error' : 'warn';
    this.logger.securityEvent(`auth.${record.eventType}`, context, level);
  }

  private async shouldDeduplicateInDb(
    record: AppendAuthAuditLogInput,
  ): Promise<boolean> {
    if (
      record.eventType !== AuthAuditEventType.LOGIN_FAILED ||
      record.failureReason === 'activation_failed' ||
      record.identifierHash === null
    ) {
      return false;
    }

    const minuteBucket = Math.floor(Date.now() / 60_000);
    const digest = createHash('sha256')
      .update(record.identifierHash)
      .update(':')
      .update(record.ipAddress ?? 'unknown')
      .update(':')
      .update(String(minuteBucket))
      .digest('hex')
      .slice(0, 32);

    const redisKey = buildRedisKey(
      REDIS_PREFIXES.AUTH,
      'audit',
      'dedupe',
      digest,
    );

    if (this.redis) {
      try {
        const result = await this.redis.set(
          redisKey,
          '1',
          'EX',
          AUDIT_LOGIN_FAILED_DEDUPE_TTL_SECONDS,
          'NX',
        );
        return result !== 'OK';
      } catch {
        // Fall back to bounded in-process LRU map when Redis is unavailable.
      }
    }

    return this.checkLocalDedupe(digest);
  }

  private checkLocalDedupe(digest: string): boolean {
    const now = Date.now();
    const expiresAt = this.localDedupeMap.get(digest);
    if (expiresAt !== undefined && expiresAt > now) {
      return true;
    }
    if (expiresAt !== undefined) {
      this.localDedupeMap.delete(digest);
    }

    if (this.localDedupeMap.size >= AUDIT_LOGIN_FAILED_LOCAL_LRU_MAX) {
      const oldestKey = this.localDedupeMap.keys().next().value;
      if (oldestKey !== undefined) {
        this.localDedupeMap.delete(oldestKey);
      }
    }

    this.localDedupeMap.set(
      digest,
      now + AUDIT_LOGIN_FAILED_DEDUPE_TTL_SECONDS * 1000,
    );
    return false;
  }
}
