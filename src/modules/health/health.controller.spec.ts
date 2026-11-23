import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';
import { HealthStatus } from './types/health.types.js';

describe('HealthController readiness', () => {
  it.each(['database', 'redis'] as const)(
    'returns 503 when %s is down',
    async (dependency) => {
      const controller = new HealthController({
        readiness: vi.fn().mockResolvedValue({
          status: HealthStatus.DEGRADED,
          checks: {
            database: dependency === 'database' ? 'down' : 'up',
            redis: dependency === 'redis' ? 'down' : 'up',
          },
        }),
      } as unknown as HealthService);

      await expect(controller.readiness()).rejects.toMatchObject({
        status: 503,
      });
    },
  );

  it('returns readiness when neither dependency is down', async () => {
    const result = {
      status: HealthStatus.OK,
      checks: { database: 'up' as const, redis: 'not_configured' as const },
    };
    const controller = new HealthController({
      readiness: vi.fn().mockResolvedValue(result),
    } as unknown as HealthService);

    await expect(controller.readiness()).resolves.toEqual(result);
  });
});
