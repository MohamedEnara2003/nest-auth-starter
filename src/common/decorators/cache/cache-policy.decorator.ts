import type { RedisPrefix } from '@infrastructure/redis/constants/redis.constants.js';
import { Reflector } from '@nestjs/core';
import { FastifyRequest } from 'fastify';



export interface CacheOptions {
  key: string;
  ttlSeconds?: number;
  /** Optional namespace prefix (default: 'cache') */
  namespace?: RedisPrefix;
  /** Add random jitter to TTL to prevent mass expiration (Cache Avalanche) */
  jitterSeconds?: number;
}

export type CachePolicyResolver = (
  req: FastifyRequest,
) => CacheOptions | null | undefined;

export const CachePolicy = Reflector.createDecorator<
  CacheOptions | CachePolicyResolver
>();