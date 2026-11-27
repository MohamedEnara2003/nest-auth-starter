import type { ConfigService } from '@nestjs/config';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { Redis } from 'ioredis';
import { ClsService } from 'nestjs-cls';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { DataSource, EntityManager } from 'typeorm';
import { RequestContextService } from '@common/context/request-context.service.js';
import type { AppLogger } from '@common/logger/logger.service.js';
import type { EnvConfig } from '@config/env.schema.js';
import type { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '../enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '../enums/auth-audit-severity.enum.js';
import { AUDIT_RECORD_EVENT } from '../events/auth-audit.event.js';
import type { AuthAuditLogRepository } from '../repositories/auth-audit-log.repository.js';
import { AuditContextEnricher } from './audit-context-enricher.service.js';
import { AuditMetadataSanitizer } from './audit-metadata-sanitizer.service.js';
import { AuthAuditService } from './auth-audit.service.js';

function createHarness(options?: {
  nodeEnv?: 'test' | 'production';
  auditEnabled?: boolean;
  redis?: Redis;
}) {
  const cls = new ClsService(new AsyncLocalStorage());
  const requestContext = new RequestContextService(cls);
  const logger = {
    authEvent: vi.fn(),
    securityEvent: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as AppLogger;

  const config = {
    get: vi.fn((key: keyof EnvConfig) => {
      if (key === 'NODE_ENV') return options?.nodeEnv ?? 'test';
      if (key === 'AUDIT_LOG_ENABLED') return options?.auditEnabled ?? true;
      if (key === 'TRANSACTION_NESTED_GUARD') return 'throw';
      return undefined;
    }),
  } as unknown as ConfigService<EnvConfig, true>;

  const dataSource = {
    transaction: vi.fn(
      async <T>(work: (em: EntityManager) => Promise<T>): Promise<T> =>
        work({} as EntityManager),
    ),
  } as unknown as DataSource;

  const transactionService = new TransactionService(
    dataSource,
    requestContext,
    config,
    logger,
  );
  const pepperService = {
    hash: vi.fn(() => ({ hash: Buffer.alloc(32, 7), version: 1 })),
  } as unknown as PepperService;
  const repo = {
    append: vi.fn(async (input: unknown) => ({ id: 'row-1', ...(input as object) })),
  } as unknown as AuthAuditLogRepository;
  const eventEmitter = {
    emit: vi.fn(),
  } as unknown as EventEmitter2;

  const service = new AuthAuditService(
    repo,
    new AuditMetadataSanitizer(logger),
    new AuditContextEnricher(requestContext, pepperService),
    transactionService,
    requestContext,
    eventEmitter,
    config,
    logger,
    options?.redis,
  );

  return {
    service,
    repo,
    transactionService,
    requestContext,
    eventEmitter,
    logger,
  };
}

describe('AuthAuditService', () => {
  it('emits structured log only after commit and emits zero logs on rollback', async () => {
    const { service, transactionService, repo, logger } = createHarness();

    await transactionService.runInTransaction(async (em) => {
      await service.recordInTransaction(
        {
          eventType: AuthAuditEventType.LOGIN_SUCCESS,
          outcome: AuthAuditOutcome.SUCCESS,
          userId: '11111111-1111-4111-8111-111111111111',
          metadata: { method: 'password', evictedSessionCount: 0 },
        },
        em,
      );
      // Must NOT emit log before transaction commits
      expect(logger.authEvent).not.toHaveBeenCalled();
    });

    expect(repo.append).toHaveBeenCalledTimes(1);
    expect(logger.authEvent).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();

    await expect(
      transactionService.runInTransaction(async (em) => {
        await service.recordInTransaction(
          {
            eventType: AuthAuditEventType.LOGIN_SUCCESS,
            outcome: AuthAuditOutcome.SUCCESS,
            userId: '11111111-1111-4111-8111-111111111111',
            metadata: { method: 'password', evictedSessionCount: 0 },
          },
          em,
        );
        throw new Error('rollback!');
      }),
    ).rejects.toThrow('rollback!');

    expect(logger.authEvent).not.toHaveBeenCalled();
    expect(logger.securityEvent).not.toHaveBeenCalled();
  });

  it('enforces call-site transaction guard on recordBestEffort (throws outside prod; logs and defers in prod)', async () => {
    const dev = createHarness({ nodeEnv: 'test' });
    await expect(
      dev.transactionService.runInTransaction(async () => {
        await dev.service.recordBestEffort({
          eventType: AuthAuditEventType.LOGIN_FAILED,
          outcome: AuthAuditOutcome.FAILURE,
          severity: AuthAuditSeverity.WARN,
        });
      }),
    ).rejects.toThrow(/must not be called inside an active database transaction/i);
    expect(dev.repo.append).not.toHaveBeenCalled();

    const prod = createHarness({ nodeEnv: 'production' });
    await prod.transactionService.runInTransaction(async () => {
      await prod.service.recordBestEffort({
        eventType: AuthAuditEventType.LOGIN_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
      });
    });

    expect(prod.repo.append).not.toHaveBeenCalled();
    expect(prod.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('recordBestEffort'),
      undefined,
      expect.objectContaining({ event: 'audit.best_effort_inside_tx' }),
    );
    expect(prod.eventEmitter.emit).toHaveBeenCalledWith(
      AUDIT_RECORD_EVENT,
      expect.objectContaining({
        params: expect.objectContaining({
          eventType: AuthAuditEventType.LOGIN_FAILED,
        }),
      }),
    );
  });

  it('emitPostTx defers until transaction exit for tx manager and emits immediately for non-tx or omitted manager', async () => {
    const { service, transactionService, eventEmitter } = createHarness();

    await transactionService.runInTransaction(async (em) => {
      service.emitPostTx(
        {
          eventType: AuthAuditEventType.TOTP_CREDENTIAL_MISSING,
          outcome: AuthAuditOutcome.FAILURE,
          severity: AuthAuditSeverity.CRITICAL,
          metadata: { flow: 'password' },
        },
        em,
      );
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });
    expect(eventEmitter.emit).toHaveBeenCalledTimes(1);

    // Non-transactional EntityManager emits immediately
    const nonTxManager = {} as EntityManager;
    service.emitPostTx(
      {
        eventType: AuthAuditEventType.LOGIN_CHALLENGE_ISSUED,
        outcome: AuthAuditOutcome.SUCCESS,
        metadata: { primaryMethod: 'password' },
      },
      nonTxManager,
    );
    expect(eventEmitter.emit).toHaveBeenCalledTimes(2);

    // Omitted EntityManager emits immediately
    service.emitPostTx({
      eventType: AuthAuditEventType.SIGNUP_VERIFIED,
      outcome: AuthAuditOutcome.SUCCESS,
    });
    expect(eventEmitter.emit).toHaveBeenCalledTimes(3);
  });

  it('deduplicates credential login_failed in DB while logging every attempt and never deduping activation_failed', async () => {
    const seen = new Set<string>();
    const redis = {
      set: vi.fn(async (key: string) => {
        if (seen.has(key)) return null;
        seen.add(key);
        return 'OK';
      }),
    } as unknown as Redis;

    const { service, repo, logger } = createHarness({ redis });

    await service.recordBestEffort({
      eventType: AuthAuditEventType.LOGIN_FAILED,
      outcome: AuthAuditOutcome.FAILURE,
      severity: AuthAuditSeverity.WARN,
      identifier: 'victim@example.com',
      ipAddress: '203.0.113.10',
      failureReason: 'invalid_password',
    });
    await service.recordBestEffort({
      eventType: AuthAuditEventType.LOGIN_FAILED,
      outcome: AuthAuditOutcome.FAILURE,
      severity: AuthAuditSeverity.WARN,
      identifier: 'victim@example.com',
      ipAddress: '203.0.113.10',
      failureReason: 'invalid_password',
    });

    // Both attempts logged via AppLogger, only 1 DB row written
    expect(logger.securityEvent).toHaveBeenCalledTimes(2);
    expect(repo.append).toHaveBeenCalledTimes(1);

    // activation_failed is never deduplicated
    await service.recordBestEffort({
      eventType: AuthAuditEventType.LOGIN_FAILED,
      outcome: AuthAuditOutcome.FAILURE,
      severity: AuthAuditSeverity.WARN,
      identifier: 'victim@example.com',
      ipAddress: '203.0.113.10',
      failureReason: 'activation_failed',
      metadata: {
        compensatedSessionId: '11111111-1111-4111-8111-111111111111',
      },
    });
    expect(repo.append).toHaveBeenCalledTimes(2);
  });

  it('respects AUDIT_LOG_ENABLED=false on best-effort writes and degrades to AppLogger on DB failure', async () => {
    const disabled = createHarness({ auditEnabled: false });
    await disabled.service.recordBestEffort({
      eventType: AuthAuditEventType.PASSWORD_RESET_REQUESTED,
      outcome: AuthAuditOutcome.SUCCESS,
      metadata: { userFound: true },
    });
    expect(disabled.logger.authEvent).toHaveBeenCalledTimes(1);
    expect(disabled.repo.append).not.toHaveBeenCalled();

    const failing = createHarness({ auditEnabled: true });
    vi.spyOn(failing.repo, 'append').mockRejectedValueOnce(
      new Error('connection lost'),
    );
    await expect(
      failing.service.recordBestEffort({
        eventType: AuthAuditEventType.REFRESH_TOKEN_REUSED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.CRITICAL,
        failureReason: 'reuse_detected',
      }),
    ).resolves.toBeUndefined();

    expect(failing.logger.securityEvent).toHaveBeenCalledWith(
      'audit.write_failed',
      expect.objectContaining({
        eventType: AuthAuditEventType.REFRESH_TOKEN_REUSED,
        reason: 'Error',
      }),
      'error',
    );
  });
});
