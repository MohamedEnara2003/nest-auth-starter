// health.service.ts
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { AppLogger } from '@common/logger/logger.service.js';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import {
  DependencyStatus,
  HealthStatus,
  ReadinessResponse,
} from './types/health.types.js';
import { QueueHealthService } from '@infrastructure/queue/queue-health.service.js';

const CHECK_TIMEOUT_MS = 2000;

const withTimeout = <T>(p: Promise<T>, ms = CHECK_TIMEOUT_MS): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Health check timeout')),
      ms,
    );
    timer.unref?.();
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

@Injectable()
export class HealthService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly logger: AppLogger,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly queueHealth: QueueHealthService,
  ) {}

  liveness() {
  return { status: HealthStatus.OK };
  }

  async readiness(): Promise<ReadinessResponse> {
    const [database, redis] = await Promise.all([
      this.checkDatabase(),
      this.checkRedis(),
    ]);

    // DB critical → لو down الـ controller يرمي 503
    const status =
      database === 'up' && redis !== 'down'
        ? HealthStatus.OK
        : HealthStatus.DEGRADED;

    return { status, checks: { database, redis } };
  }

  async checkQueues () {
    const queues = await this.queueHealth.check();
    const unhealthy = Object.values(queues).some((q) => q.paused || q.failed > 0);
    return { status: unhealthy ? 'degraded' : 'ok', queues };
  }




  private async checkDatabase(): Promise<DependencyStatus> {
    try {
      await withTimeout(this.dataSource.query('SELECT 1'));
      return 'up';
    } catch (error) {
      this.logger.warn('Readiness: database unavailable', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return 'down';
    }
  }

  private async checkRedis(): Promise<DependencyStatus> {
    if (!this.config.get<string>('REDIS_URL')) {
      return this.config.get<string>('NODE_ENV') === 'production'
        ? 'down'
        : 'not_configured';
    }
    try {
      const response = await withTimeout(this.redis.ping());
      if (response !== 'PONG') {
        throw new Error('Redis ping returned an unexpected response');
      }
      return 'up';
    } catch (error) {
      this.logger.warn('Readiness: redis unavailable', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return 'down';
    }
  }



}