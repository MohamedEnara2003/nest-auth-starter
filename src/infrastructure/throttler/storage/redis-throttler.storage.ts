import { Inject, Injectable } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';
import {
  REDIS_CLIENT,
  REDIS_PREFIXES,
} from '@infrastructure/redis/constants/redis.constants.js';
import { withRedisUnavailable } from '@infrastructure/redis/redis.errors.js';

const THROTTLE_LUA_SCRIPT = `
  local hitKey = KEYS[1]
  local blockKey = KEYS[2]
  local ttl = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])
  local blockDuration = tonumber(ARGV[3])

  local isBlocked = redis.call('GET', blockKey)
  if isBlocked then
    local totalHits = tonumber(redis.call('GET', hitKey) or limit + 1)
    local timeToExpire = redis.call('PTTL', hitKey)
    local timeToBlockExpire = redis.call('PTTL', blockKey)
    return { totalHits, timeToExpire, 1, timeToBlockExpire }
  end

  local totalHits = redis.call('INCR', hitKey)
  local timeToExpire = redis.call('PTTL', hitKey)
  if timeToExpire < 0 then
    redis.call('PEXPIRE', hitKey, ttl)
    timeToExpire = ttl
  end

  if totalHits > limit and blockDuration > 0 then
    redis.call('SET', blockKey, '1', 'PX', blockDuration)
    return { totalHits, timeToExpire, 1, blockDuration }
  end

  return { totalHits, timeToExpire, 0, 0 }
`;

type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;

@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly prefix = REDIS_PREFIXES.THROTTLER;

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    // Both keys must share a hash tag: EVAL requires one cluster slot, and
    // hashing also keeps raw IPs / user ids out of Redis keys.
    const tag = createHash('sha256')
      .update(`${throttlerName}:${key}`)
      .digest('base64url')
      .slice(0, 22);
    const hitKey = `${this.prefix}:{${tag}}:hits`;
    const blockKey = `${this.prefix}:{${tag}}:blocked`;

    const [totalHits, timeToExpire, isBlocked, timeToBlockExpire] =
      (await withRedisUnavailable('throttler', () =>
        this.redis.eval(
        THROTTLE_LUA_SCRIPT,
        2,
        hitKey,
        blockKey,
        ttl,
        limit,
        blockDuration,
        ),
      )) as [number, number, number, number];

    return {
      totalHits,
      timeToExpire: Math.max(0, Math.ceil(timeToExpire / 1000)),
      isBlocked: isBlocked === 1,
      timeToBlockExpire: Math.max(0, Math.ceil(timeToBlockExpire / 1000)),
    };
  }
}