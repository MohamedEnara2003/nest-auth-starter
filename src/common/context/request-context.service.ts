import { Injectable } from '@nestjs/common';
import { ClsService, type ClsStore } from 'nestjs-cls';
import type { RequestContext } from './request-context.interface.js';

interface RequestContextClsStore extends ClsStore {
  requestContext?: RequestContext;
  inTransaction?: boolean;
}

@Injectable()
export class RequestContextService {
  constructor(private readonly cls: ClsService<RequestContextClsStore>) {}

  runWithContext<T>(context: RequestContext, callback: () => T): T {
    return this.cls.run({ ifNested: 'override' }, () => {
      const snapshot: RequestContext = { ...context };
      this.cls.set('requestContext', snapshot);
      this.cls.set('inTransaction', Boolean(context.inTransaction));
      return callback();
    });
  }

  get(): RequestContext | undefined {
    if (!this.cls.isActive()) return undefined;
    return this.cls.get('requestContext');
  }

  getRequestId(): string | undefined {
    return this.get()?.requestId;
  }

  getClientRequestId(): string | null | undefined {
    return this.get()?.clientRequestId;
  }

  isInTransaction(): boolean {
    if (!this.cls.isActive()) return false;
    return this.cls.get('inTransaction') === true;
  }

  /**
   * Executes `fn` inside a cloned child CLS scope with `inTransaction = true`.
   * Values written to CLS inside the subtree are not visible to the caller afterwards,
   * and sibling async operations (e.g., `Promise.all`) are unaffected.
   */
  runInTransactionScope<T>(fn: () => Promise<T>): Promise<T> {
    return this.cls.run({ ifNested: 'inherit' }, () => {
      const current = this.get();
      if (current) {
        this.cls.set('requestContext', { ...current, inTransaction: true });
      }
      this.cls.set('inTransaction', true);
      return fn();
    });
  }
}
