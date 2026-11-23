import type { RedisPrefix } from '../constants/redis.constants.js';

export interface CacheSetOptions {
  /** Time-to-live in seconds */
  ttlSeconds?: number;
  /** Optional namespace prefix (default: 'cache') */
  namespace?: RedisPrefix;
  /** Add random jitter to TTL to prevent mass expiration (Cache Avalanche) */
  jitterSeconds?: number;
}

/** @deprecated Use CacheSetOptions. */
export type ICacheSetOptions = CacheSetOptions;