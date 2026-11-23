import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AppLogger } from '@common/logger/logger.service.js';
import { REDIS_CLIENT } from './constants/redis.constants.js';
import { redisClientProvider } from './redis.provider.js';
import { CacheService } from './services/cache.service.js';
import { AuthStateService } from './services/auth-state.service.js';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { CacheInterceptor } from './interceptor/cache.interceptor.js';

@Global()
@Module({
  providers: [
    redisClientProvider,
    CacheService,
    AuthStateService,
    {
      provide: APP_INTERCEPTOR,
      useClass: CacheInterceptor,
    },
  ],
  exports: [REDIS_CLIENT, CacheService, AuthStateService],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly logger: AppLogger,
  ) {}

  async onApplicationShutdown(signal?: string): Promise<void> {
    if (this.redis.status === 'end') return;

    this.logger.log(`Closing Redis connection on ${signal ?? 'shutdown'}...`);

    // QUIT on a connection that is not ready would sit in the offline queue.
    if (this.redis.status !== 'ready') {
      this.redis.disconnect();
      return;
    }

    try {
      await this.redis.quit();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Graceful Redis quit failed (${message}); forcing disconnect`,
      );
      this.redis.disconnect();
    }
  }
}
