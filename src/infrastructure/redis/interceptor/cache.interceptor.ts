import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { Observable, of } from 'rxjs';
import { concatMap } from 'rxjs/operators';
import { CachePolicy } from '@common/decorators/cache/cache-policy.decorator.js';
import type {
  CacheOptions,
  CachePolicyResolver,
} from '@common/decorators/cache/cache-policy.decorator.js';
import type { PaginationMeta } from '@common/types/response.model.js';
import { Paginated } from '@common/types/response.model.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { AppLogger } from '@common/logger/logger.service.js';

interface CachedPaginatedResult {
  cacheEntryType: 'paginated-result';
  items: unknown[];
  meta: PaginationMeta;
}

interface CachedValue {
  cacheEntryType: 'value';
  value: unknown;
}

@Injectable()
export class CacheInterceptor implements NestInterceptor {

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheService: CacheService,
    private readonly logger: AppLogger,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    if (context.getType() !== 'http') return next.handle();

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (request.method !== 'GET') return next.handle();

    const metadata = this.reflector.getAllAndOverride<
      CacheOptions | CachePolicyResolver | undefined
    >(CachePolicy, [context.getHandler(), context.getClass()]);

    if (!metadata) return next.handle();

    const options = typeof metadata === 'function' ? metadata(request) : metadata;

    if(!options) return next.handle();


    let cached: unknown;
    try {
      cached = await this.cacheService.get<unknown>(
        options.key,
        options.namespace,
      );
    } catch (error) {
      this.logCacheError('read', error);
      return next.handle();
    }

    if (cached !== null) {
      return of(this.restoreCachedResult(cached));
    }

    return next.handle().pipe(
      concatMap(async (result: unknown) => {
        if (
          result === null ||
          result === undefined ||
          result instanceof StreamableFile
        ) {
          return result;
        }

        try {
          await this.cacheService.set(
            options.key,
            this.prepareCacheValue(result),
            {
              ttlSeconds: options.ttlSeconds,
              namespace: options.namespace,
              jitterSeconds: options.jitterSeconds,
            },
          );
        } catch (error) {
          this.logCacheError('write', error);
        }

        return result;
      }),
    );
  }

  private prepareCacheValue(value: unknown): unknown {
    if (value instanceof Paginated) {
      const cached: CachedPaginatedResult = {
        cacheEntryType: 'paginated-result',
        items: value.items,
        meta: value.meta,
      };
      return cached;
    }

    const cached: CachedValue = { cacheEntryType: 'value', value };
    return cached;
  }

  private restoreCachedResult(value: unknown): unknown {
    if (
      typeof value === 'object' &&
      value !== null &&
      'cacheEntryType' in value &&
      value.cacheEntryType === 'paginated-result' &&
      'items' in value &&
      Array.isArray(value.items) &&
      'meta' in value &&
      typeof value.meta === 'object' &&
      value.meta !== null
    ) {
      return new Paginated(value.items, value.meta as PaginationMeta);
    }

    if (
      typeof value === 'object' &&
      value !== null &&
      'cacheEntryType' in value &&
      value.cacheEntryType === 'value' &&
      'value' in value
    ) {
      return value.value;
    }

    return value;
  }

  private logCacheError(operation: 'read' | 'write', error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    const trace = error instanceof Error ? error.stack : undefined;
    this.logger.error(`Cache ${operation} failed: ${detail}`, trace);
  }
}
