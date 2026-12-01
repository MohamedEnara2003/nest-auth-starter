import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { ConfigService } from '@nestjs/config';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { RedisThrottlerStorage } from './storage/redis-throttler.storage.js';
import {
  buildThrottlers,
  CustomThrottlerModule,
} from './custom-throttler.module.js';

const config = {
  get: (_key: string, defaultValue?: unknown) => defaultValue,
  getOrThrow: (_key: string) => 10,
};

@Global()
@Module({
  providers: [
    { provide: ConfigService, useValue: config },
    { provide: AppLogger, useValue: { log: vi.fn(), error: vi.fn() } },
  ],
  exports: [ConfigService, AppLogger],
})
class TestDependenciesModule {}

describe('CustomThrottlerModule', () => {
  it('uses the canonical validated short and default throttle settings', () => {
    const values: Record<string, number> = {
      THROTTLE_SHORT_TTL_SECONDS: 5,
      THROTTLE_SHORT_LIMIT: 7,
      THROTTLE_DEFAULT_TTL_SECONDS: 45,
      THROTTLE_DEFAULT_LIMIT: 80,
    };
    const throttlers = buildThrottlers({
      get: (_key: string, defaultValue?: unknown) => defaultValue,
      getOrThrow: (key: string) => values[key],
    } as ConfigService);
    const byName = new Map(
      throttlers.map((throttler) => [throttler.name, throttler]),
    );

    expect(byName.get('short')).toMatchObject({ limit: 7, ttl: 5000 });
    expect(byName.get('default')).toMatchObject({ limit: 80, ttl: 45_000 });
  });

  it('configures distinct strict OTP-verification and session throttles', () => {
    const throttlers = buildThrottlers({
      get: (_key: string, defaultValue?: unknown) => defaultValue,
      getOrThrow: (key: string) =>
        ({
          AUTH_OTP_VERIFY_IDENTIFIER_LIMIT: 5,
          AUTH_OTP_VERIFY_IDENTIFIER_TTL_SECONDS: 300,
          AUTH_SESSIONS_IP_LIMIT: 120,
          AUTH_SESSIONS_IP_TTL_SECONDS: 60,
          AUTH_OAUTH_IP_LIMIT: 20,
          AUTH_OAUTH_IP_TTL_SECONDS: 300,
        })[key],
    } as ConfigService);
    const byName = new Map(
      throttlers.map((throttler) => [throttler.name, throttler]),
    );

    expect(byName.get('authOtpVerifyIdentifier')).toMatchObject({
      limit: 5,
      ttl: 300_000,
    });
    expect(byName.get('authSessionsIp')).toMatchObject({
      limit: 120,
      ttl: 60_000,
    });
    expect(byName.get('authOAuthIp')).toMatchObject({
      limit: 20,
      ttl: 300_000,
    });
  });

  it('hashes challenge identifiers into isolated throttle trackers', async () => {
    const throttlers = buildThrottlers({
      get: (_key: string, defaultValue?: unknown) => defaultValue,
      getOrThrow: (key: string) =>
        ({
          AUTH_CHALLENGE_IDENTIFIER_LIMIT: 5,
          AUTH_CHALLENGE_IDENTIFIER_TTL_SECONDS: 300,
        })[key] ?? 10,
    } as ConfigService);
    const tracker = throttlers.find(
      (throttler) => throttler.name === 'authChallengeIdentifier',
    )?.getTracker;

    expect(tracker).toBeTypeOf('function');
    if (!tracker) return;

    const first = await tracker(
      {
        body: { challengeId: 'challenge-one' },
        ip: '198.51.100.10',
      } as never,
      {} as never,
    );
    const second = await tracker(
      {
        body: { challengeId: 'challenge-two' },
        ip: '198.51.100.10',
      } as never,
      {} as never,
    );

    expect(first).not.toBe(second);
    expect(first).not.toContain('challenge-one');
    expect(first).not.toContain('198.51.100.10');
  });

  it('hashes reset tokens and authenticated user IDs in password throttle trackers', async () => {
    const throttlers = buildThrottlers({
      get: (_key: string, defaultValue?: unknown) => defaultValue,
      getOrThrow: (key: string) =>
        ({
          AUTH_PASSWORD_RESET_IP_LIMIT: 10,
          AUTH_PASSWORD_RESET_IP_TTL_SECONDS: 300,
          AUTH_PASSWORD_RESET_IDENTIFIER_LIMIT: 5,
          AUTH_PASSWORD_RESET_IDENTIFIER_TTL_SECONDS: 300,
          AUTH_RESET_TOKEN_IDENTIFIER_LIMIT: 5,
          AUTH_RESET_TOKEN_IDENTIFIER_TTL_SECONDS: 300,
          AUTH_PASSWORD_CHANGE_IP_LIMIT: 10,
          AUTH_PASSWORD_CHANGE_IP_TTL_SECONDS: 300,
          AUTH_SENSITIVE_IDENTIFIER_LIMIT: 5,
          AUTH_SENSITIVE_IDENTIFIER_TTL_SECONDS: 300,
        })[key],
    } as ConfigService);
    const byName = new Map(
      throttlers.map((throttler) => [throttler.name, throttler]),
    );
    const tokenTracker = byName.get('authResetTokenIdentifier')?.getTracker;
    const userTracker = byName.get('authSensitiveIdentifier')?.getTracker;
    expect(byName.get('authPasswordResetIp')).toMatchObject({
      limit: 10,
      ttl: 300_000,
    });
    expect(byName.get('authPasswordChangeIp')).toMatchObject({
      limit: 10,
      ttl: 300_000,
    });
    expect(tokenTracker).toBeTypeOf('function');
    expect(userTracker).toBeTypeOf('function');
    if (!tokenTracker || !userTracker) return;

    const token = 'locator.secret-reset-token';
    const tokenId = await tokenTracker(
      {
        body: { token },
        ip: '198.51.100.11',
      } as never,
      {} as never,
    );
    const userId = 'private-user-id';
    const sensitiveId = await userTracker(
      {
        user: { userId },
        ip: '198.51.100.12',
      } as never,
      {} as never,
    );

    expect(tokenId).not.toContain(token);
    expect(tokenId).not.toContain('198.51.100.11');
    expect(sensitiveId).not.toContain(userId);
    expect(sensitiveId).not.toContain('198.51.100.12');
    expect(() =>
      userTracker({ ip: '198.51.100.12' } as never, {} as never),
    ).toThrow();
  });

  it('configures user and sensitive IP/identity throttles without IP fallback', async () => {
    const throttlers = buildThrottlers({
      get: (_key: string, defaultValue?: unknown) => defaultValue,
      getOrThrow: (key: string) =>
        ({
          AUTH_USER_IP_LIMIT: 60,
          AUTH_USER_IP_TTL_SECONDS: 60,
          AUTH_USER_IDENTIFIER_LIMIT: 30,
          AUTH_USER_IDENTIFIER_TTL_SECONDS: 60,
          AUTH_SENSITIVE_IP_LIMIT: 10,
          AUTH_SENSITIVE_IP_TTL_SECONDS: 300,
        })[key] ?? 10,
    } as ConfigService);
    const byName = new Map(
      throttlers.map((throttler) => [throttler.name, throttler]),
    );

    expect(byName.get('authUserIp')).toMatchObject({ limit: 60, ttl: 60_000 });
    expect(byName.get('authUserIdentifier')).toMatchObject({
      limit: 30,
      ttl: 60_000,
    });
    expect(byName.get('authSensitiveIp')).toMatchObject({
      limit: 10,
      ttl: 300_000,
    });

    const userTracker = byName.get('authUserIdentifier')?.getTracker;
    expect(userTracker).toBeTypeOf('function');
    if (!userTracker) return;
    const tracked = await userTracker(
      { user: { userId: 'user-abc' }, ip: '198.51.100.13' } as never,
      {} as never,
    );
    expect(tracked).toMatch(/^user:[a-f0-9]{64}$/);
    expect(tracked).not.toContain('user-abc');
    expect(() =>
      userTracker({ ip: '198.51.100.13' } as never, {} as never),
    ).toThrow();
  });

  it('resolves throttler storage and cache from the shared Redis client module', async () => {
    const redisClient = {
      status: 'ready',
      eval: vi.fn(),
      quit: vi.fn(),
    };
    const testingModule = await Test.createTestingModule({
      imports: [TestDependenciesModule, CustomThrottlerModule],
    })
      .overrideProvider(REDIS_CLIENT)
      .useValue(redisClient)
      .compile();

    expect(testingModule.get(RedisThrottlerStorage)).toBeInstanceOf(
      RedisThrottlerStorage,
    );
    expect(testingModule.get(CacheService)).toBeInstanceOf(CacheService);
    expect(testingModule.get(REDIS_CLIENT, { strict: false })).toBe(
      redisClient,
    );

    await testingModule.close();
  });
});
