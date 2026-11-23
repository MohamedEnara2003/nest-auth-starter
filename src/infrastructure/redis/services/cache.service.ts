import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import {
  DEFAULT_CACHE_JITTER_SECONDS,
  DEFAULT_CACHE_TTL_SECONDS,
} from '../constants/cache.constants.js';
import {
  REDIS_CLIENT,
  REDIS_PREFIXES,
  buildRedisKey,
} from '../constants/redis.constants.js';
import type { RedisPrefix } from '../constants/redis.constants.js';
import type { CacheSetOptions } from '../interfaces/cache-options.interface.js';
import type { LuaScript } from '../lua/lua-script.js';
import { withRedisUnavailable } from '../redis.errors.js';

export class CacheSerializationError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'CacheSerializationError';
  }
}

export class CacheDeserializationError extends Error {
  constructor(key: string, cause?: unknown) {
    super(
      `Cached value at "${key}" is not valid JSON`,
      cause === undefined ? undefined : { cause },
    );
    this.name = 'CacheDeserializationError';
  }
}

@Injectable()
export class CacheService {
  private readonly inflightRemembers = new Map<string, Promise<unknown>>();

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async runScript<T>(
    script: LuaScript,
    keys: readonly string[],
    args: readonly (string | number)[] = [],
  ): Promise<T> {
    const scriptArgs = [...keys, ...args];
    return withRedisUnavailable('script', async () => {
      try {
        return (await this.redis.evalsha(
          script.sha,
          keys.length,
          ...scriptArgs,
        )) as T;
      } catch (error) {
        if (!this.isNoScriptError(error)) throw error;
        return (await this.redis.eval(
          script.source,
          keys.length,
          ...scriptArgs,
        )) as T;
      }
    });
  }

  buildKey(
    key: string,
    namespace: RedisPrefix = REDIS_PREFIXES.CACHE,
  ): string {
    return buildRedisKey(namespace, key);
  }

  async set(
    key: string,
    value: unknown,
    options?: CacheSetOptions,
  ): Promise<void> {
    const fullKey = this.buildKey(key, options?.namespace);
    const baseTtl = this.validateInteger(
      options?.ttlSeconds ?? DEFAULT_CACHE_TTL_SECONDS,
      'ttlSeconds',
      true,
    );
    const jitterSeconds = this.validateInteger(
      options?.jitterSeconds ?? DEFAULT_CACHE_JITTER_SECONDS,
      'jitterSeconds',
      false,
    );
    const ttl = this.resolveTtl(baseTtl, jitterSeconds);
    const serialized = this.serialize(value);

    if (ttl > 0) {
      await withRedisUnavailable('write', () =>
        this.redis.set(fullKey, serialized, 'EX', ttl),
      );
      return;
    }
    await withRedisUnavailable('write', () =>
      this.redis.set(fullKey, serialized),
    );
  }

  async del(key: string, namespace?: RedisPrefix): Promise<void> {
    const fullKey = this.buildKey(key, namespace);
    await withRedisUnavailable('delete', () => this.redis.del(fullKey));
  }

  async exists(key: string, namespace?: RedisPrefix): Promise<boolean> {
    const fullKey = this.buildKey(key, namespace);
    const count = await withRedisUnavailable('exists', () =>
      this.redis.exists(fullKey),
    );
    return count > 0;
  }

  async ttl(key: string, namespace?: RedisPrefix): Promise<number> {
    const fullKey = this.buildKey(key, namespace);
    return withRedisUnavailable('ttl', () => this.redis.ttl(fullKey));
  }

  async remember<T>(
    key: string,
    ttlSeconds: number,
    factory: () => Promise<T>,
    namespace?: RedisPrefix,
  ): Promise<T> {
    this.validateInteger(ttlSeconds, 'ttlSeconds', true);
    const cached = await this.get<T>(key, namespace);
    if (cached !== null) return cached;

    const fullKey = this.buildKey(key, namespace);
    const existing = this.inflightRemembers.get(fullKey);
    if (existing) return (await existing) as T;

    const freshPromise = (async () => {
      const fresh = await factory();
      await this.set(key, fresh, { ttlSeconds, namespace });
      return fresh;
    })();

    this.inflightRemembers.set(fullKey, freshPromise);
    try {
      return (await freshPromise) as T;
    } finally {
      this.inflightRemembers.delete(fullKey);
    }
  }

  async delByPattern(
    pattern: string,
    namespace: RedisPrefix = REDIS_PREFIXES.CACHE,
  ): Promise<number> {
    if (!pattern.trim()) {
      throw new Error('Redis delete pattern must not be empty');
    }
    const matchPattern = `${namespace}:${pattern}`;
    let cursor = '0';
    let deletedCount = 0;

    await withRedisUnavailable('pattern delete', async () => {
      do {
        const [nextCursor, keys] = await this.redis.scan(
          cursor,
          'MATCH',
          matchPattern,
          'COUNT',
          100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          deletedCount += await this.redis.unlink(...keys);
        }
      } while (cursor !== '0');
    });

    return deletedCount;
  }

  async get<T>(key: string, namespace?: RedisPrefix): Promise<T | null> {
    const fullKey = this.buildKey(key, namespace);
    const raw = await withRedisUnavailable('read', () =>
      this.redis.get(fullKey),
    );
    if (raw === null) return null;

    try {
      return JSON.parse(raw) as T;
    } catch (error) {
      throw new CacheDeserializationError(fullKey, error);
    }
  }

  private serialize(value: unknown): string {
    this.assertSerializable(value);
    try {
      const serialized = JSON.stringify(value);
      if (serialized === undefined) {
        throw new CacheSerializationError(
          'Value cannot be serialized to JSON',
        );
      }
      return serialized;
    } catch (error) {
      if (error instanceof CacheSerializationError) throw error;
      const message =
        error instanceof Error ? error.message : 'Unknown serialization error';
      throw new CacheSerializationError(
        `Value cannot be serialized to JSON: ${message}`,
        error,
      );
    }
  }

  private assertSerializable(value: unknown): void {
    const seen = new Set<object>();

    const visit = (current: unknown): void => {
      if (typeof current === 'bigint') {
        throw new CacheSerializationError('BigInt values are not supported');
      }
      if (
        typeof current === 'undefined' ||
        typeof current === 'function' ||
        typeof current === 'symbol'
      ) {
        throw new CacheSerializationError(
          `${typeof current} values are not supported`,
        );
      }
      if (typeof current === 'number' && !Number.isFinite(current)) {
        throw new CacheSerializationError(
          'Infinity and NaN values are not supported',
        );
      }
      if (typeof current !== 'object' || current === null) return;
      if (seen.has(current)) {
        throw new CacheSerializationError('Circular values are not supported');
      }
      seen.add(current);
      if (Array.isArray(current)) {
        current.forEach(visit);
        return;
      }
      Object.values(current).forEach(visit);
    };

    visit(value);
  }

  private validateInteger(
    value: number,
    name: 'ttlSeconds' | 'jitterSeconds',
    allowZero: boolean,
  ): number {
    if (!Number.isInteger(value)) {
      throw new RangeError(`${name} must be an integer`);
    }
    if (allowZero ? value < 0 : value < 0) {
      throw new RangeError(`${name} must be zero or greater`);
    }
    return value;
  }

  private resolveTtl(baseTtl: number, jitterSeconds: number): number {
    if (baseTtl === 0 || jitterSeconds === 0) return baseTtl;
    const jitter = Math.floor(Math.random() * (jitterSeconds + 1));
    return baseTtl + jitter;
  }

  private isNoScriptError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    return error.message.toUpperCase().includes('NOSCRIPT');
  }
}
