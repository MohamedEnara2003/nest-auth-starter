import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { SECURITY_EVENTS } from '@common/events/security.events.js';
import type { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import type { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import type { CacheService } from '@infrastructure/redis/services/cache.service.js';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { UserCredentialRepository } from '../repositories/user-credential.repository.js';
import { CredentialVerificationService } from './credential-verification.service.js';

describe('CredentialVerificationService', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const storedCredential = {
    id: 'cred-1',
    userId,
    passwordHash: 'argon2-hash',
    pepperVersion: 1,
  };

  function createHarness() {
    let failures = 0;
    let lockUntil = 0;

    const credentials = {
      findByUserId: vi.fn().mockResolvedValue(storedCredential),
    };
    const hashing = {
      verifyCredential: vi.fn(async (password: string) => ({
        valid: password === 'Correct-Pass-1!',
        needsRehash: false,
      })),
    };
    const cache = {
      buildKey: vi.fn((segment: string, ns: string) => `${ns}:${segment}`),
      runScript: vi.fn(
        async (
          script: { name: string },
          _keys: readonly string[],
          args?: readonly (string | number)[],
        ) => {
          const now = Date.now();
          if (script.name === 'lock-ttl.lua') {
            return lockUntil > now ? lockUntil - now : -2;
          }
          if (script.name === 'reset-attempt.lua') {
            failures = 0;
            lockUntil = 0;
            return 1;
          }
          // step-up-attempt.lua
          if (lockUntil > now) {
            return [0, lockUntil - now];
          }
          const threshold = Number(args?.[0] ?? 5);
          const lockSeconds = Number(args?.[1] ?? 900);
          failures += 1;
          if (failures < threshold) {
            return [1, failures];
          }
          lockUntil = now + lockSeconds * 1000;
          failures = 0;
          return [2, lockSeconds * 1000];
        },
      ),
    };
    const redisKeyHasher = {
      digest: vi.fn(() => '42'.repeat(32)),
    };
    const eventEmitter = {
      emit: vi.fn(),
    };

    const service = new CredentialVerificationService(
      credentials as unknown as UserCredentialRepository,
      hashing as unknown as HashingService,
      cache as unknown as CacheService,
      redisKeyHasher as unknown as RedisKeyHasherService,
      undefined,
      eventEmitter as unknown as EventEmitter2,
    );

    return { service, credentials, hashing, cache, eventEmitter };
  }

  it('locks step-up verification for 900s after 5 wrong password attempts across flows and rejects attempt 6 with 429 + Retry-After even with valid password', async () => {
    const { service, hashing, eventEmitter } = createHarness();

    // 5 consecutive wrong currentPassword calls across change_password and totp_disable
    for (let attempt = 1; attempt <= 5; attempt++) {
      const flow = attempt <= 3 ? 'change_password' : 'totp_disable';
      await expect(
        service.verifyPassword(userId, 'Wrong-Pass-1!', flow),
      ).resolves.toBeNull();
    }

    expect(eventEmitter.emit).toHaveBeenCalledWith(
      SECURITY_EVENTS.STEP_UP_LOCKED,
      expect.objectContaining({
        userId,
        flow: 'totp_disable',
        lockSeconds: 900,
      }),
    );

    // 6th call with VALID password still gets 429 RATE_LIMITED with Retry-After and skips Argon2
    hashing.verifyCredential.mockClear();
    await expect(
      service.verifyPassword(userId, 'Correct-Pass-1!', 'totp_disable'),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(AppException);
      const appErr = err as AppException;
      expect(appErr.getStatus()).toBe(429);
      expect(appErr.code).toBe(ErrorCode.RATE_LIMITED);
      expect(appErr.retryAfterMs).toBeGreaterThan(0);
      return true;
    });
    expect(hashing.verifyCredential).not.toHaveBeenCalled();

    // Subsequent blocked attempts do not spam duplicate STEP_UP_LOCKED audit events
    const lockedEvents = eventEmitter.emit.mock.calls.filter(
      ([eventName]) => eventName === SECURITY_EVENTS.STEP_UP_LOCKED,
    );
    expect(lockedEvents).toHaveLength(1);
  });

  it('resets partial failure counter after a valid step-up password verification', async () => {
    const { service } = createHarness();

    for (let i = 0; i < 4; i++) {
      await expect(
        service.verifyPassword(userId, 'Wrong-Pass-1!', 'change_password'),
      ).resolves.toBeNull();
    }

    await expect(
      service.verifyPassword(userId, 'Correct-Pass-1!', 'change_password'),
    ).resolves.toEqual(storedCredential);

    // Counter was reset: 4 more wrong attempts do not lock the user
    for (let i = 0; i < 4; i++) {
      await expect(
        service.verifyPassword(userId, 'Wrong-Pass-1!', 'email_change'),
      ).resolves.toBeNull();
    }

    await expect(
      service.verifyPassword(userId, 'Correct-Pass-1!', 'email_change'),
    ).resolves.toEqual(storedCredential);
  });
});
