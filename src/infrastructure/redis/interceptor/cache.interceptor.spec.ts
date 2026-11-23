import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { firstValueFrom, of } from 'rxjs';
import {
  CacheOptions,
  CachePolicyResolver,
} from '@common/decorators/cache/cache-policy.decorator.js';
import { Paginated } from '@common/types/response.model.js';
import { REDIS_PREFIXES } from '../constants/redis.constants.js';
import { CacheService } from '../services/cache.service.js';
import { CacheInterceptor } from './cache.interceptor.js';
import { AppLogger } from '@common/logger/logger.service.js';

describe('CacheInterceptor', () => {
  const request = { method: 'GET' } as FastifyRequest;
  const handler = () => undefined;
  class TestController {}

  let policy: CacheOptions | CachePolicyResolver | undefined;
  let get: ReturnType<typeof vi.fn>;
  let set: ReturnType<typeof vi.fn>;
  let getAllAndOverride: ReturnType<typeof vi.fn>;
  let loggerError: ReturnType<typeof vi.fn>;
  let interceptor: CacheInterceptor;
  let context: ExecutionContext;

  beforeEach(() => {
    policy = {
      key: 'test-key',
      ttlSeconds: 30,
      namespace: REDIS_PREFIXES.AUTH,
      jitterSeconds: 5,
    };
    get = vi.fn().mockResolvedValue(null);
    set = vi.fn().mockResolvedValue(undefined);
    getAllAndOverride = vi.fn(() => policy);
    const reflector = { getAllAndOverride } as unknown as Reflector;
    const cacheService = { get, set } as unknown as CacheService;
    loggerError = vi.fn();
    const logger = { error: loggerError } as unknown as AppLogger;
    interceptor = new CacheInterceptor(reflector, cacheService , logger);
    context = {
      getType: () => 'http',
      getHandler: () => handler,
      getClass: () => TestController,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  });

  it('returns cached falsy values without executing the handler', async () => {
    get.mockResolvedValue(false);
    const handle = vi.fn(() => of('fresh'));
    const next = { handle } as unknown as CallHandler;

    await expect(
      firstValueFrom(await interceptor.intercept(context, next)),
    ).resolves.toBe(false);
    expect(handle).not.toHaveBeenCalled();
  });

  it('caches the raw handler result with the complete policy options', async () => {
    const result = { healthy: true };
    const next = { handle: vi.fn(() => of(result)) } as unknown as CallHandler;

    await expect(
      firstValueFrom(await interceptor.intercept(context, next)),
    ).resolves.toEqual(result);
    expect(set).toHaveBeenCalledWith(
      'test-key',
      { cacheEntryType: 'value', value: result },
      {
        ttlSeconds: 30,
        namespace: REDIS_PREFIXES.AUTH,
        jitterSeconds: 5,
      },
    );
  });

  it('restores paginated results from the cache', async () => {
    const page = Paginated.of([{ id: 'one' }], 1, 10, 1);
    get.mockResolvedValue({
      cacheEntryType: 'paginated-result',
      items: page.items,
      meta: page.meta,
    });
    const handle = vi.fn(() => of('fresh'));
    const next = { handle } as unknown as CallHandler;

    const result = await firstValueFrom(
      await interceptor.intercept(context, next),
    );

    expect(result).toBeInstanceOf(Paginated);
    expect(result).toEqual(page);
    expect(handle).not.toHaveBeenCalled();
  });

  it('continues normally when the cache cannot be read', async () => {
    get.mockRejectedValue(new Error('Redis unavailable'));
    const handle = vi.fn(() => of('fresh'));
    const next = { handle } as unknown as CallHandler;

    await expect(
      firstValueFrom(await interceptor.intercept(context, next)),
    ).resolves.toBe('fresh');
    expect(handle).toHaveBeenCalledOnce();
    expect(loggerError).toHaveBeenCalledOnce();
  });

  it('continues normally when the cache cannot be written', async () => {
    set.mockRejectedValue(new Error('Redis unavailable'));
    const next = { handle: vi.fn(() => of('fresh')) } as unknown as CallHandler;

    await expect(
      firstValueFrom(await interceptor.intercept(context, next)),
    ).resolves.toBe('fresh');
    expect(loggerError).toHaveBeenCalledOnce();
  });
});
