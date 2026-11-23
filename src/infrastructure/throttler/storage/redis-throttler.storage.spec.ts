import type { Redis } from 'ioredis';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

describe('RedisThrottlerStorage', () => {
  let redis: { eval: ReturnType<typeof vi.fn> };
  let storage: RedisThrottlerStorage;

  beforeEach(() => {
    redis = {
      eval: vi.fn().mockResolvedValue([1, 60_000, 0, 0]),
    };
    storage = new RedisThrottlerStorage(redis as unknown as Redis);
  });

  it('uses one hash tag for both keys so EVAL stays in a single cluster slot', async () => {
    await storage.increment('ip:203.0.113.7', 60_000, 10, 0, 'authLoginIp');

    const [, numKeys, hitKey, blockKey] = redis.eval.mock.calls[0] as [
      string,
      number,
      string,
      string,
    ];

    expect(numKeys).toBe(2);
    const hitTag = hitKey.match(/\{([^}]+)\}/)?.[1];
    const blockTag = blockKey.match(/\{([^}]+)\}/)?.[1];
    expect(hitTag).toBeDefined();
    expect(blockTag).toBe(hitTag);
    expect(hitKey).not.toContain('203.0.113.7');
    expect(blockKey).not.toContain('203.0.113.7');
  });

  it('converts millisecond TTLs to seconds', async () => {
    redis.eval.mockResolvedValueOnce([11, 61_000, 1, 30_000]);

    await expect(
      storage.increment('ip:203.0.113.7', 60_000, 10, 30_000, 'authLoginIp'),
    ).resolves.toEqual({
      totalHits: 11,
      timeToExpire: 61,
      isBlocked: true,
      timeToBlockExpire: 30,
    });
  });
});
