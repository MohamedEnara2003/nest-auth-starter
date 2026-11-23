import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { RequestContextService } from '@common/context/request-context.service.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { EnvConfig } from '@config/env.schema.js';

interface TxOutbox {
  onCommit: Array<() => void>;
  onExit: Array<() => void>;
}

@Injectable()
export class TransactionService {
  private readonly outboxes = new WeakMap<EntityManager, TxOutbox>();

  constructor(
    private readonly dataSource: DataSource,
    @Optional() private readonly requestContext?: RequestContextService,
    @Optional() private readonly config?: ConfigService<EnvConfig, true>,
    @Optional() private readonly logger?: AppLogger,
  ) {}

  async runInTransaction<T>(
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    if (this.requestContext?.isInTransaction()) {
      if (this.shouldThrowOnNestedTransaction()) {
        throw new Error(
          'Nested TransactionService.runInTransaction() calls are forbidden; pass the active EntityManager instead',
        );
      }
      this.logger?.error(
        'Nested TransactionService.runInTransaction() call detected; pass the active EntityManager instead',
        undefined,
        {
          event: 'transaction.nested_call_detected',
          requestId: this.requestContext.getRequestId(),
        },
      );
    }

    let activeManager: EntityManager | undefined;
    let committed = false;

    try {
      const result = await this.dataSource.transaction(async (manager) => {
        activeManager = manager;
        this.outboxes.set(manager, { onCommit: [], onExit: [] });
        if (this.requestContext) {
          return this.requestContext.runInTransactionScope(() => work(manager));
        }
        return work(manager);
      });
      committed = true;
      return result;
    } finally {
      const outbox = activeManager
        ? this.outboxes.get(activeManager)
        : undefined;
      if (activeManager) {
        this.outboxes.delete(activeManager);
      }
      if (outbox) {
        if (committed) {
          this.runCallbacks(outbox.onCommit, 'afterCommit');
        }
        this.runCallbacks(outbox.onExit, 'afterExit');
      }
    }
  }

  afterCommit(manager: EntityManager, cb: () => void): void {
    const outbox = this.outboxes.get(manager);
    if (!outbox) {
      this.runCallback(cb, 'afterCommit');
      return;
    }
    outbox.onCommit.push(cb);
  }

  afterExit(manager: EntityManager, cb: () => void): void {
    const outbox = this.outboxes.get(manager);
    if (!outbox) {
      this.runCallback(cb, 'afterExit');
      return;
    }
    outbox.onExit.push(cb);
  }

  private shouldThrowOnNestedTransaction(): boolean {
    const configured = this.config?.get('TRANSACTION_NESTED_GUARD', {
      infer: true,
    });
    if (configured !== undefined) {
      return configured === 'throw';
    }
    const nodeEnv =
      this.config?.get('NODE_ENV', { infer: true }) ?? process.env.NODE_ENV;
    return nodeEnv !== 'production';
  }

  private runCallbacks(callbacks: Array<() => void>, hook: string): void {
    for (const cb of callbacks) {
      this.runCallback(cb, hook);
    }
  }

  private runCallback(cb: () => void, hook: string): void {
    try {
      cb();
    } catch (error) {
      this.logger?.error(
        `Transaction ${hook} hook failed`,
        error instanceof Error ? error.stack : undefined,
        {
          event: 'transaction.hook_failed',
          hook,
          reason: error instanceof Error ? error.name : 'UnknownError',
          requestId: this.requestContext?.getRequestId(),
        },
      );
    }
  }
}
