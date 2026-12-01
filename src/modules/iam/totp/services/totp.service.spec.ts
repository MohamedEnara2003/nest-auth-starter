import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SECURITY_EVENTS } from '@common/events/security.events.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { EnvConfig } from '@config/env.schema.js';
import { EncryptionService } from '@infrastructure/crypto/services/encryption.service.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { PENDING_STATE_SCRIPTS } from '@infrastructure/redis/lua/pending-state.scripts.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import type { EntityManager } from 'typeorm';
import type { UserRecoveryCodeRepository } from '../repositories/user-recovery-code.repository.js';
import type { UserTotpCredentialRepository } from '../repositories/user-totp-credential.repository.js';
import { TotpCryptoService } from './totp-crypto.service.js';
import { normalizeRecoveryCode, TotpService } from './totp.service.js';

describe('TotpService', () => {
  const keyV1 = randomBytes(32).toString('hex');
  const keyV2 = randomBytes(32).toString('hex');
  const em = {} as EntityManager;

  function buildHarness(options?: {
    currentEncVersion?: number;
    totpMaxFailedAttempts?: number;
    recoveryMaxFailedAttempts?: number;
  }) {
    const configMap = {
      HMAC_PEPPERS: { '1': 'old-pepper-0123456789-0123456789', '2': 'new-pepper-0123456789-0123456789' },
      HMAC_PEPPER_CURRENT: 2,
      TOTP_ENCRYPTION_KEYS: { '1': keyV1, '2': keyV2 },
      TOTP_ENCRYPTION_KEY_CURRENT: options?.currentEncVersion ?? 2,
      TOTP_ISSUER: 'NestAuthStarter',
      TOTP_WINDOW: 1,
      TOTP_SETUP_TTL_SECONDS: 600,
      TOTP_MAX_FAILED_ATTEMPTS: options?.totpMaxFailedAttempts ?? 5,
      TOTP_LOCK_SECONDS: 900,
      RECOVERY_CODE_MAX_FAILED_ATTEMPTS: options?.recoveryMaxFailedAttempts ?? 5,
      RECOVERY_CODE_LOCK_SECONDS: 900,
      REDIS_KEY_SECRET: 'totp-spec-redis-key-secret-at-least-32-chars',
    };

    const config = {
      get: vi.fn((key: keyof typeof configMap) => configMap[key]),
      getOrThrow: vi.fn((key: keyof typeof configMap) => configMap[key]),
    } as unknown as ConfigService<EnvConfig, true>;

    const pepperService = new PepperService(config);
    const redisKeyHasher = new RedisKeyHasherService(config);
    const encryptionService = new EncryptionService(config);
    const totpCrypto = new TotpCryptoService(config);

    const store = new Map<string, unknown>();
    const failures = new Map<string, number>();
    const locks = new Map<string, number>();

    const cache = {
      buildKey: vi.fn(
        (key: string, ns: string = REDIS_PREFIXES.CACHE) => `${ns}:${key}`,
      ),
      set: vi.fn(async (key: string, val: unknown, opts?: { namespace?: string }) => {
        store.set(`${opts?.namespace ?? REDIS_PREFIXES.CACHE}:${key}`, val);
      }),
      get: vi.fn(async (key: string, ns: string = REDIS_PREFIXES.CACHE) => {
        return store.get(`${ns}:${key}`) ?? null;
      }),
      del: vi.fn(async (key: string, ns: string = REDIS_PREFIXES.CACHE) => {
        store.delete(`${ns}:${key}`);
      }),
      runScript: vi.fn(
        async (
          script: { name: string },
          keys: string[],
          args: (string | number)[] = [],
        ) => {
          if (script === PENDING_STATE_SCRIPTS.claim) {
            if (!store.has(keys[0]) || store.has(keys[1])) return 0;
            store.set(keys[1], args[0]);
            return 1;
          }
          if (script === PENDING_STATE_SCRIPTS.release) {
            if (store.get(keys[0]) === args[0]) {
              store.delete(keys[0]);
              return 1;
            }
            return 0;
          }
          if (script === PENDING_STATE_SCRIPTS.consume) {
            if (store.get(keys[1]) === args[0] && store.has(keys[0])) {
              store.delete(keys[0]);
              store.delete(keys[1]);
              return 1;
            }
            return 0;
          }
          if (script.name === 'lock-ttl.lua') {
            return locks.get(keys[0]) ?? 0;
          }
          if (script.name === 'reset-attempt.lua') {
            failures.delete(keys[0]);
            locks.delete(keys[1]);
            return 1;
          }
          if (script.name === '../lua/totp-attempt.lua') {
            const existingLock = locks.get(keys[1]) ?? 0;
            if (existingLock > 0) return [0, existingLock];
            const next = (failures.get(keys[0]) ?? 0) + 1;
            failures.set(keys[0], next);
            const threshold = Number(args[0]);
            const lockSec = Number(args[1]);
            if (next < threshold) return [1, next];
            locks.set(keys[1], lockSec * 1000);
            failures.delete(keys[0]);
            return [2, lockSec * 1000];
          }
          throw new Error(`Unexpected script: ${script.name}`);
        },
      ),
    } as unknown as CacheService;

    const totpCredentialRepo = {
      insertForUser: vi.fn().mockResolvedValue({}),
      findByUserId: vi.fn(),
      existsForUser: vi.fn().mockResolvedValue(true),
      updateLastUsedStepIfNewer: vi.fn().mockResolvedValue(true),
      deleteForUser: vi.fn().mockResolvedValue(1),
    } as unknown as UserTotpCredentialRepository;

    const recoveryCodeRepo = {
      replaceForUser: vi.fn().mockResolvedValue(undefined),
      consumeIfUnused: vi.fn().mockResolvedValue(true),
      countUnused: vi.fn().mockResolvedValue(9),
      deleteForUser: vi.fn().mockResolvedValue(10),
    } as unknown as UserRecoveryCodeRepository;

    const logger = {
      warn: vi.fn(),
    } as unknown as AppLogger;

    const eventEmitter = {
      emit: vi.fn(),
    };
    const transactionService = {
      afterExit: vi.fn((_em: EntityManager, cb: () => void) => cb()),
    };
    const requestContext = {
      get: vi.fn(() => ({
        requestId: '11111111-1111-4111-8111-111111111111',
        clientRequestId: null,
        ipAddress: '203.0.113.1',
        userAgent: 'Test/1.0',
        deviceId: null,
      })),
    };

    const service = new TotpService(
      config,
      cache,
      pepperService,
      redisKeyHasher,
      encryptionService,
      totpCrypto,
      totpCredentialRepo,
      recoveryCodeRepo,
      logger,
      transactionService as never,
      eventEmitter as never,
      requestContext as never,
    );

    return {
      service,
      config,
      cache,
      store,
      failures,
      locks,
      pepperService,
      encryptionService,
      totpCrypto,
      totpCredentialRepo,
      recoveryCodeRepo,
      logger,
      eventEmitter,
      transactionService,
    };
  }

  function generateCodeAt(secretBase32: string, step: number): string {
    return new TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(secretBase32),
    }).generate({ timestamp: step * 30_000 });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts enrollment, claims, verifies initial code, persists credential + 10 recovery codes, and consumes pending state', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000 * 30_000);
    const h = buildHarness();

    const setup = await h.service.startEnrollment('user-1', 'user@example.com');
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.otpauthUri).toContain('otpauth://totp/');
    expect(setup.qrCodeDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(h.cache.set).toHaveBeenCalledWith(
      expect.stringContaining(':totp-setup-state'),
      expect.objectContaining({
        keyVersion: 2,
        encryptedSecretBase64: expect.any(String),
      }),
      expect.objectContaining({
        namespace: REDIS_PREFIXES.AUTH,
        ttlSeconds: 600,
        jitterSeconds: 0,
      }),
    );

    const claim = await h.service.claimPendingEnrollment('user-1');
    expect(claim).not.toBeNull();
    // Second concurrent claim fails while claimed
    await expect(h.service.claimPendingEnrollment('user-1')).resolves.toBeNull();

    const code = generateCodeAt(setup.secret, 1_000);
    const matchedStep = await h.service.verifyPendingCode('user-1', claim!, code);
    expect(matchedStep).toBe(1_000);

    const recoveryCodes = await h.service.persistEnrollment(
      'user-1',
      claim!,
      matchedStep,
      em,
    );
    expect(recoveryCodes).toHaveLength(10);
    for (const c of recoveryCodes) {
      expect(c).toMatch(
        /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}$/,
      );
    }
    expect(h.totpCredentialRepo.insertForUser).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        keyVersion: 2,
        lastUsedStep: 1_000,
      }),
      em,
    );
    expect(h.recoveryCodeRepo.replaceForUser).toHaveBeenCalledTimes(1);

    await expect(
      h.service.consumePendingEnrollment('user-1', claim!.claimId),
    ).resolves.toBe(true);
  });

  it('rejects same-step replay WITHOUT incrementing TOTP failure count, while incrementing for invalid or older-step codes', async () => {
    vi.useFakeTimers();
    const h = buildHarness({ totpMaxFailedAttempts: 3 });
    const secret = h.totpCrypto.generateSecret();
    const encrypted = h.encryptionService.encrypt(secret, 'user-1');

    const step = 2_000;
    vi.setSystemTime(step * 30_000);

    vi.mocked(h.totpCredentialRepo.findByUserId).mockResolvedValue({
      userId: 'user-1',
      encryptedSecret: encrypted.ciphertext,
      keyVersion: encrypted.keyVersion,
      lastUsedStep: String(step),
    } as never);

    // Same-step replay (matchedStep === lastUsedStep): throws OTP_INVALID, 0 failures recorded even after 5 retries
    const sameStepCode = generateCodeAt(secret, step);
    for (let i = 0; i < 5; i++) {
      await expect(
        h.service.verifyUserTotp('user-1', sameStepCode, em),
      ).rejects.toMatchObject({
        code: ErrorCode.OTP_INVALID,
        status: 400,
      });
    }
    expect(h.failures.size).toBe(0);
    expect(h.locks.size).toBe(0);

    // Older-step replay (matchedStep = step - 1 < lastUsedStep = step): increments failure count
    const olderStepCode = generateCodeAt(secret, step - 1);
    await expect(
      h.service.verifyUserTotp('user-1', olderStepCode, em),
    ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID, status: 400 });

    // Wrong code: increments failure count (#2)
    await expect(
      h.service.verifyUserTotp('user-1', '000000', em),
    ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID, status: 400 });

    // Third failure reaches threshold (3) -> 429 RATE_LIMITED with retryAfterMs
    await expect(
      h.service.verifyUserTotp('user-1', '000000', em),
    ).rejects.toMatchObject({
      code: ErrorCode.RATE_LIMITED,
      status: 429,
      retryAfterMs: 900_000,
    });
    expect(h.locks.size).toBe(1);
  });

  it('performs lazy re-encryption when keyVersion is stale during verifyUserTotp', async () => {
    vi.useFakeTimers();
    const step = 3_000;
    vi.setSystemTime(step * 30_000);

    // Encrypt initially under v1
    const v1Harness = buildHarness({ currentEncVersion: 1 });
    const secret = v1Harness.totpCrypto.generateSecret();
    const v1Encrypted = v1Harness.encryptionService.encrypt(secret, 'user-1');

    // Verify under rotated service (current = 2)
    const rotated = buildHarness({ currentEncVersion: 2 });
    vi.mocked(rotated.totpCredentialRepo.findByUserId).mockResolvedValue({
      userId: 'user-1',
      encryptedSecret: v1Encrypted.ciphertext,
      keyVersion: 1,
      lastUsedStep: String(step - 1),
    } as never);

    const code = generateCodeAt(secret, step);
    await rotated.service.verifyUserTotp('user-1', code, em);

    expect(
      rotated.totpCredentialRepo.updateLastUsedStepIfNewer,
    ).toHaveBeenCalledWith(
      'user-1',
      step,
      expect.objectContaining({
        keyVersion: 2,
        encryptedSecret: expect.any(Buffer),
      }),
      em,
    );
    const reencryptedArg = vi.mocked(
      rotated.totpCredentialRepo.updateLastUsedStepIfNewer,
    ).mock.calls[0][2];
    expect(
      rotated.encryptionService
        .decrypt(reencryptedArg!.encryptedSecret, 2, 'user-1')
        .toString('utf8'),
    ).toBe(secret);
  });

  it('normalizes recovery codes, rejects malformed inputs without DB lookup, and keeps TOTP and recovery locks independent', async () => {
    expect(normalizeRecoveryCode(' abcd-efgh-ilom-npqr ')).toBe(
      'ABCDEFGH110MNPQR',
    );
    expect(normalizeRecoveryCode('ABCD-EFGH-JKLM-NPQR')).toBe(
      'ABCDEFGHJK1MNPQR',
    );
    expect(normalizeRecoveryCode('ABCD-EFGH-JKMN-PQRU')).toBeNull();
    expect(normalizeRecoveryCode('SHORT-CODE')).toBeNull();

    const h = buildHarness({
      totpMaxFailedAttempts: 2,
      recoveryMaxFailedAttempts: 2,
    });
    const secret = h.totpCrypto.generateSecret();
    const enc = h.encryptionService.encrypt(secret, 'user-1');
    vi.mocked(h.totpCredentialRepo.findByUserId).mockResolvedValue({
      userId: 'user-1',
      encryptedSecret: enc.ciphertext,
      keyVersion: enc.keyVersion,
      lastUsedStep: null,
    } as never);

    // Lock the TOTP counter
    await expect(
      h.service.verifyUserTotp('user-1', 'bad', em),
    ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID });
    await expect(
      h.service.verifyUserTotp('user-1', 'bad', em),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, status: 429 });

    // Recovery code verification still succeeds while TOTP is locked!
    const validRecovery = 'ABCD-EFGH-JKMN-PQRS';
    await expect(
      h.service.consumeRecoveryCode('user-1', validRecovery, em),
    ).resolves.toBe(9);
    expect(h.recoveryCodeRepo.consumeIfUnused).toHaveBeenCalledWith(
      'user-1',
      h.pepperService.hashForAllVersions(
        HashPurpose.RECOVERY_CODE,
        'ABCDEFGHJKMNPQRS',
      ),
      em,
    );

    // Malformed recovery input skips DB lookup and counts against recovery lock
    vi.mocked(h.recoveryCodeRepo.consumeIfUnused).mockClear();
    await expect(
      h.service.consumeRecoveryCode('user-1', 'bad-format', em),
    ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID, status: 400 });
    expect(h.recoveryCodeRepo.consumeIfUnused).not.toHaveBeenCalled();

    await expect(
      h.service.consumeRecoveryCode('user-1', 'also-bad', em),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, status: 429 });
  });

  it('clears user credentials and pending Redis state best-effort', async () => {
    const h = buildHarness();

    await h.service.removeAllForUser('user-1', em);
    expect(h.recoveryCodeRepo.deleteForUser).toHaveBeenCalledWith('user-1', em);
    expect(h.totpCredentialRepo.deleteForUser).toHaveBeenCalledWith('user-1', em);

    vi.mocked(h.cache.del).mockRejectedValueOnce(new Error('redis down'));
    await expect(h.service.clearPendingState('user-1')).resolves.toBeUndefined();
    expect(h.logger.warn).toHaveBeenCalledWith(
      'Failed to clear pending TOTP setup state',
      { userId: 'user-1', error: 'Error' },
    );
  });

  it('emits neutral security.* events via TransactionService.afterExit and has zero AuditModule imports', async () => {
    const h = buildHarness({ recoveryMaxFailedAttempts: 1 });
    await expect(
      h.service.consumeRecoveryCode('user-1', 'bad-format', em),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, status: 429 });

    expect(h.transactionService.afterExit).toHaveBeenCalledWith(
      em,
      expect.any(Function),
    );
    expect(h.eventEmitter.emit).toHaveBeenCalledWith(
      SECURITY_EVENTS.RECOVERY_CODE_FAILED,
      expect.objectContaining({ userId: 'user-1' }),
    );
    expect(h.eventEmitter.emit).toHaveBeenCalledWith(
      SECURITY_EVENTS.RECOVERY_CODE_LOCKED,
      expect.objectContaining({ userId: 'user-1', lockSeconds: 900 }),
    );

    // Static decoupling invariant: TotpService & TotpModule must never import AuditModule or audit types
    const totpServiceSrc = readFileSync(
      join(process.cwd(), 'src/modules/iam/totp/services/totp.service.ts'),
      'utf8',
    );
    const totpModuleSrc = readFileSync(
      join(process.cwd(), 'src/modules/iam/totp/totp.module.ts'),
      'utf8',
    );
    expect(totpServiceSrc).not.toMatch(
      /modules\/(?:iam\/)?audit|AuditModule|AuthAudit/,
    );
    expect(totpModuleSrc).not.toMatch(
      /modules\/(?:iam\/)?audit|AuditModule|AuthAudit/,
    );
  });
});
