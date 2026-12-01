import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '@config/env.schema.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import type { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import type { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { LoginAttemptService } from './login-attempt.service.js';

describe('LoginAttemptService', () => {
  let cache: {
    runScript: ReturnType<typeof vi.fn>;
    buildKey: ReturnType<typeof vi.fn>;
  };
  let service: LoginAttemptService;

  beforeEach(() => {
    cache = {
      runScript: vi.fn(),
      buildKey: vi.fn(
        (key: string, namespace?: string) => `${namespace ?? 'cache'}:${key}`,
      ),
    };
    const redisKeyHasher = {
      digest: vi.fn((_purpose: HashPurpose, value: string) =>
        Buffer.from(`digest:${value}`).toString('hex'),
      ),
    };
    const config = {
      getOrThrow: vi.fn((key: string) => {
        const values: Record<string, number> = {
          LOGIN_MAX_FAILED_ATTEMPTS: 3,
          LOGIN_FAILURE_WINDOW_SECONDS: 900,
          LOGIN_LOCK_BASE_SECONDS: 60,
          LOGIN_LOCK_MAX_SECONDS: 3600,
        };
        return values[key];
      }),
    } as unknown as ConfigService<EnvConfig, true>;

    service = new LoginAttemptService(
      cache as unknown as CacheService,
      redisKeyHasher as unknown as RedisKeyHasherService,
      config,
    );
  });

  it('hashes the identifier into Redis keys instead of using the email', async () => {
    cache.runScript.mockResolvedValueOnce(0);

    await service.isLocked('User@Example.com');

    const [, keys] = cache.runScript.mock.calls[0];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain('login-attempt:');
    expect(keys[0]).not.toContain('user@example.com');
    expect(cache.buildKey).toHaveBeenCalled();
  });

  it('counts a failure and returns remaining state', async () => {
    cache.runScript.mockResolvedValueOnce([1, 2]);

    await expect(service.recordFailure('user@example.com')).resolves.toEqual({
      locked: false,
      lockRemainingMs: 0,
      failures: 2,
    });
  });

  it('reports a lock and its remaining time', async () => {
    cache.runScript
      .mockResolvedValueOnce([0, 45_000])
      .mockResolvedValueOnce([2, 60_000]);

    await expect(service.recordFailure('user@example.com')).resolves.toEqual({
      locked: true,
      lockRemainingMs: 45_000,
      failures: 3,
    });
    await expect(service.recordFailure('user@example.com')).resolves.toEqual({
      locked: true,
      lockRemainingMs: 60_000,
      failures: 3,
    });
  });

  it('clears failures and the lock on a successful login', async () => {
    cache.runScript.mockResolvedValueOnce(1);

    await service.reset('user@example.com');

    const [, keys] = cache.runScript.mock.calls[0];
    expect(keys).toHaveLength(2);
    expect(keys).toEqual([
      expect.stringContaining(':failures'),
      expect.stringContaining(':lock'),
    ]);
  });

  it('passes the threshold, window and capped backoff to Redis', async () => {
    cache.runScript.mockResolvedValueOnce([1, 1]);

    await service.recordFailure('user@example.com');

    const [, keys, args] = cache.runScript.mock.calls[0];
    expect(keys).toEqual([
      expect.stringContaining(':failures'),
      expect.stringContaining(':lock'),
      expect.stringContaining(':level'),
    ]);
    expect(args).toEqual([3, 900_000, 60, 3600, 86_400]);
  });
});