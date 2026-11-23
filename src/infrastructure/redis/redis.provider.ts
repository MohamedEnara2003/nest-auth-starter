import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { AppLogger } from '@common/logger/logger.service.js';
import { REDIS_CLIENT } from './constants/redis.constants.js';

const DEFAULT_REDIS_URL = 'redis://localhost:6379';

/**
 * In production a missing REDIS_URL must fail at startup instead of silently
 * connecting to localhost. Outside production the local default is kept.
 */

function resolveRedisUrl(config: ConfigService): string {
  if (config.get<string>('NODE_ENV') === 'production') {
    return config.getOrThrow<string>('REDIS_URL');
  }
  return config.get<string>('REDIS_URL', DEFAULT_REDIS_URL);
}

export const redisClientProvider: Provider<Redis> = {
  provide: REDIS_CLIENT,
  inject: [ConfigService, AppLogger],
  useFactory: (config: ConfigService, logger: AppLogger): Redis => {
    // Never log the URL: it may contain credentials.
    const client = new Redis(resolveRedisUrl(config), {
      commandTimeout: config.getOrThrow<number>('REDIS_COMMAND_TIMEOUT_MS'),
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      enableAutoPipelining: true,
      retryStrategy: (times) => Math.min(times * 100, 3000),
    });

    client.on('ready', () => logger.log('Redis client ready'));
    client.on('reconnecting', (delayMs: number) =>
      logger.warn(`Redis client reconnecting in ${delayMs}ms`),
    );
    client.on('end', () => logger.warn('Redis connection closed'));
    client.on('error', (err: Error) =>
      logger.error(`Redis client error: ${err.message}`, err.stack),
    );

    return client;
  },
};
