import type { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { DataSource, EntityManager } from 'typeorm';
import { RequestContextService } from '@common/context/request-context.service.js';
import type { AppLogger } from '@common/logger/logger.service.js';
import type { EnvConfig } from '@config/env.schema.js';
import { TransactionService } from './transaction.service.js';

function createHarness(options?: {
  nodeEnv?: 'development' | 'production' | 'test';
  nestedGuard?: 'throw' | 'log';
}) {
  const cls = new ClsService(new AsyncLocalStorage());
  const requestContext = new RequestContextService(cls);
  const logger = {
    error: vi.fn(),
    warn: vi.fn(),
    log: vi.fn(),
  } as unknown as AppLogger;

  const config = {
    get: vi.fn((key: keyof EnvConfig) => {
      if (key === 'TRANSACTION_NESTED_GUARD') return options?.nestedGuard;
      if (key === 'NODE_ENV') return options?.nodeEnv ?? 'test';
      return undefined;
    }),
  } as unknown as ConfigService<EnvConfig, true>;

  const dataSource = {
    transaction: vi.fn(
      async <T>(work: (manager: EntityManager) => Promise<T>): Promise<T> => {
        const manager = {} as EntityManager;
        return work(manager);
      },
    ),
  } as unknown as DataSource;

  const service = new TransactionService(
    dataSource,
    requestContext,
    config,
    logger,
  );

  return { service, dataSource, requestContext, logger, config };
}

describe('TransactionService', () => {
  it('flushes afterCommit then afterExit on commit with isInTransaction === false', async () => {
    const { service, requestContext } = createHarness();
    const order: string[] = [];

    const result = await service.runInTransaction(async (manager) => {
      expect(requestContext.isInTransaction()).toBe(true);
      service.afterCommit(manager, () => {
        expect(requestContext.isInTransaction()).toBe(false);
        order.push('commit-1');
      });
      service.afterExit(manager, () => {
        expect(requestContext.isInTransaction()).toBe(false);
        order.push('exit-1');
      });
      service.afterCommit(manager, () => {
        order.push('commit-2');
      });
      order.push('work');
      return 'done';
    });

    expect(result).toBe('done');
    expect(order).toEqual(['work', 'commit-1', 'commit-2', 'exit-1']);
    expect(requestContext.isInTransaction()).toBe(false);
  });

  it('discards afterCommit and still runs afterExit on rollback', async () => {
    const { service, requestContext } = createHarness();
    const onCommit = vi.fn();
    const onExit = vi.fn(() => {
      expect(requestContext.isInTransaction()).toBe(false);
    });

    await expect(
      service.runInTransaction(async (manager) => {
        service.afterCommit(manager, onCommit);
        service.afterExit(manager, onExit);
        throw new Error('domain failure');
      }),
    ).rejects.toThrow('domain failure');

    expect(onCommit).not.toHaveBeenCalled();
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(requestContext.isInTransaction()).toBe(false);
  });

  it('isolates throwing afterCommit and afterExit callbacks without failing the committed transaction', async () => {
    const { service, logger } = createHarness();
    const secondCommit = vi.fn();
    const onExit = vi.fn();

    const value = await service.runInTransaction(async (manager) => {
      service.afterCommit(manager, () => {
        throw new Error('logger boom');
      });
      service.afterCommit(manager, secondCommit);
      service.afterExit(manager, () => {
        throw new Error('exit boom');
      });
      service.afterExit(manager, onExit);
      return 123;
    });

    expect(value).toBe(123);
    expect(secondCommit).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('invokes afterCommit and afterExit immediately for a non-transactional EntityManager', () => {
    const { service } = createHarness();
    const nonTxManager = {} as EntityManager;
    const commitCb = vi.fn();
    const exitCb = vi.fn();

    service.afterCommit(nonTxManager, commitCb);
    service.afterExit(nonTxManager, exitCb);

    expect(commitCb).toHaveBeenCalledTimes(1);
    expect(exitCb).toHaveBeenCalledTimes(1);
  });

  it('forbids nested runInTransaction outside production (throw mode)', async () => {
    const { service } = createHarness({
      nodeEnv: 'test',
      nestedGuard: 'throw',
    });

    await expect(
      service.runInTransaction(async () =>
        service.runInTransaction(async () => 'nested'),
      ),
    ).rejects.toThrow(/Nested TransactionService\.runInTransaction/i);
  });

  it('logs and proceeds on nested runInTransaction in production (log mode)', async () => {
    const { service, logger } = createHarness({
      nodeEnv: 'production',
      nestedGuard: 'log',
    });

    const result = await service.runInTransaction(async () =>
      service.runInTransaction(async () => 'nested-ok'),
    );

    expect(result).toBe('nested-ok');
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Nested TransactionService.runInTransaction'),
      undefined,
      expect.objectContaining({ event: 'transaction.nested_call_detected' }),
    );
  });

  it('keeps sibling non-transactional work unaffected during Promise.all', async () => {
    const { service, requestContext } = createHarness();

    await requestContext.runWithContext(
      {
        requestId: '11111111-1111-4111-8111-111111111111',
        clientRequestId: null,
        ipAddress: null,
        userAgent: null,
        deviceId: null,
      },
      async () => {
        const [txState, siblingState] = await Promise.all([
          service.runInTransaction(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            return requestContext.isInTransaction();
          }),
          (async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return requestContext.isInTransaction();
          })(),
        ]);

        expect(txState).toBe(true);
        expect(siblingState).toBe(false);
        expect(requestContext.isInTransaction()).toBe(false);
      },
    );
  });

  it('maintains isolated per-EntityManager outboxes for concurrent sibling transactions', async () => {
    const { service, requestContext } = createHarness();
    const committedCallback = vi.fn();
    const rolledBackCallback = vi.fn();
    const rolledBackExit = vi.fn();

    await requestContext.runWithContext(
      {
        requestId: '11111111-1111-4111-8111-111111111111',
        clientRequestId: null,
        ipAddress: null,
        userAgent: null,
        deviceId: null,
      },
      async () => {
        const results = await Promise.allSettled([
          service.runInTransaction(async (manager) => {
            service.afterCommit(manager, committedCallback);
            await new Promise((resolve) => setTimeout(resolve, 15));
            return 'tx-a-committed';
          }),
          service.runInTransaction(async (manager) => {
            service.afterCommit(manager, rolledBackCallback);
            service.afterExit(manager, rolledBackExit);
            await new Promise((resolve) => setTimeout(resolve, 5));
            throw new Error('tx-b-failed');
          }),
        ]);

        expect(results[0]).toEqual({
          status: 'fulfilled',
          value: 'tx-a-committed',
        });
        expect(results[1].status).toBe('rejected');
      },
    );

    expect(committedCallback).toHaveBeenCalledTimes(1);
    expect(rolledBackCallback).not.toHaveBeenCalled();
    expect(rolledBackExit).toHaveBeenCalledTimes(1);
  });
});
