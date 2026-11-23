import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { AppLogger } from '@common/logger/logger.service.js';
import { QueueHealthService } from '@infrastructure/queue/queue-health.service.js';
import { HealthService } from './health.service.js';
import { HealthStatus } from './types/health.types.js';

function createHealthService(options: {
  redisUrl?: string;
  nodeEnv?: string;
  ping?: ReturnType<typeof vi.fn>;
}) {
  const configValues: Record<string, unknown> = {
    NODE_ENV: options.nodeEnv ?? 'test',
    ...(options.redisUrl ? { REDIS_URL: options.redisUrl } : {}),
  };
  const config = {
    get: vi.fn((key: string, defaultValue?: unknown) =>
      key in configValues ? configValues[key] : defaultValue,
    ),
  };
  const redis = { ping: options.ping ?? vi.fn().mockResolvedValue('PONG') };
  const service = new HealthService(
    { query: vi.fn().mockResolvedValue([]) } as unknown as DataSource,
    config as unknown as ConfigService,
    { warn: vi.fn() } as unknown as AppLogger,
    redis as unknown as Redis,
    { check: vi.fn() } as unknown as QueueHealthService,
  );

  return { service, redis };
}

describe('HealthService Redis readiness', () => {
  it('reports Redis up when ping returns PONG', async () => {
    const { service, redis } = createHealthService({
      redisUrl: 'redis://localhost:6379',
    });

    await expect(service.readiness()).resolves.toEqual({
      status: HealthStatus.OK,
      checks: { database: 'up', redis: 'up' },
    });
    expect(redis.ping).toHaveBeenCalledOnce();
  });

  it('reports Redis down when ping fails', async () => {
    const { service } = createHealthService({
      redisUrl: 'redis://localhost:6379',
      ping: vi.fn().mockRejectedValue(new Error('redis unavailable')),
    });

    await expect(service.readiness()).resolves.toMatchObject({
      status: HealthStatus.DEGRADED,
      checks: { redis: 'down' },
    });
  });

  it('reports Redis down when ping times out', async () => {
    vi.useFakeTimers();
    try {
      const { service } = createHealthService({
        redisUrl: 'redis://localhost:6379',
        ping: vi.fn(() => new Promise<string>(() => undefined)),
      });

      const readiness = service.readiness();
      await vi.advanceTimersByTimeAsync(2000);

      await expect(readiness).resolves.toMatchObject({
        status: HealthStatus.DEGRADED,
        checks: { redis: 'down' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports Redis not configured outside production when REDIS_URL is unset', async () => {
    const { service, redis } = createHealthService({ nodeEnv: 'test' });

    await expect(service.readiness()).resolves.toMatchObject({
      status: HealthStatus.OK,
      checks: { redis: 'not_configured' },
    });
    expect(redis.ping).not.toHaveBeenCalled();
  });

  it('reports Redis down in production when REDIS_URL is unset', async () => {
    const { service, redis } = createHealthService({ nodeEnv: 'production' });

    await expect(service.readiness()).resolves.toMatchObject({
      status: HealthStatus.DEGRADED,
      checks: { redis: 'down' },
    });
    expect(redis.ping).not.toHaveBeenCalled();
  });
});
