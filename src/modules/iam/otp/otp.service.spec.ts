import type { ConfigService } from '@nestjs/config';
import type { MailProducer } from '@infrastructure/mail/mail.producer.js';
import type { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import type { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { OtpService } from './otp.service.js';
import { OTPTypeEnum } from '@common/enums/otp-type.enum.js';
import { OTP_SCRIPTS } from './otp.scripts.js';

describe('OtpService', () => {
  let cache: {
    runScript: ReturnType<typeof vi.fn>;
    buildKey: ReturnType<typeof vi.fn>;
  };
  let mailProducer: { enqueueOtpEmail: ReturnType<typeof vi.fn> };
  let redisKeyHasher: { digest: ReturnType<typeof vi.fn> };
  let service: OtpService;

  beforeEach(() => {
    cache = {
      runScript: vi.fn(),
      buildKey: vi.fn(
        (key: string, namespace?: string) =>
          `${namespace ?? 'cache'}:${key}`,
      ),
    };
    mailProducer = {
      enqueueOtpEmail: vi.fn().mockResolvedValue(undefined),
    };
    redisKeyHasher = {
      digest: vi.fn((_purpose: unknown, value: string) =>
        Buffer.from(`hashed:${value}`).toString('hex'),
      ),
    };
    const config = {
      getOrThrow: vi.fn((key: string) => {
        const values: Record<string, number> = {
          OTP_EXPIRATION_TIME: 300,
          MAX_RETRY_COUNT: 5,
          SHORT_COOLDOWN_TIME: 60,
          LONG_COOLDOWN_TIME: 3600,
          OTP_RESEND_WINDOW_TIME: 3600,
          MAX_RESEND_COUNT: 5,
        };
        return values[key];
      }),
    } as unknown as ConfigService;

    service = new OtpService(
      cache as unknown as CacheService,
      redisKeyHasher as unknown as RedisKeyHasherService,
      mailProducer as unknown as MailProducer,
      config,
    );
  });

  it('returns sent on the first request', async () => {
    cache.runScript.mockResolvedValueOnce([1, 60_000]);

    await expect(
      service.requestOTP(
        'User@example.com',
        OTPTypeEnum.CONFIRM_EMAIL,
        'User',
      ),
    ).resolves.toEqual({ status: 'sent', cooldownMs: 60_000 });
    expect(mailProducer.enqueueOtpEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'user@example.com',
        type: OTPTypeEnum.CONFIRM_EMAIL,
        OTP: expect.stringMatching(/^\d{6}$/),
      }),
    );
  });

  it('throws a localized rate-limit error during cooldown', async () => {
    cache.runScript.mockResolvedValueOnce([0, 45_000]);

    const error = await service
      .requestOTP('user@example.com', OTPTypeEnum.CONFIRM_EMAIL)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppException);
    if (!(error instanceof AppException)) throw new Error('Expected AppException');
    expect(error.code).toBe(ErrorCode.RATE_LIMITED);
    expect(error.retryAfterMs).toBe(45_000);
    expect(error.getPayload().message).toBe('error.otp.cooldown');
    expect(mailProducer.enqueueOtpEmail).not.toHaveBeenCalled();
  });

  it('throws a localized rate-limit error when the resend limit is reached', async () => {
    cache.runScript.mockResolvedValueOnce([2, 300_000]);

    const error = await service
      .requestOTP('user@example.com', OTPTypeEnum.CONFIRM_EMAIL)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppException);
    if (!(error instanceof AppException)) throw new Error('Expected AppException');
    expect(error.code).toBe(ErrorCode.RATE_LIMITED);
    expect(error.retryAfterMs).toBe(300_000);
    expect(error.getPayload().message).toBe('error.otp.resendLimitReached');
    expect(mailProducer.enqueueOtpEmail).not.toHaveBeenCalled();
  });

  it('rejects a new request while the identifier is locked', async () => {
    cache.runScript.mockResolvedValueOnce([3, 1_800_000]);

    const error = await service
      .requestOTP('user@example.com', OTPTypeEnum.CONFIRM_EMAIL)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppException);
    if (!(error instanceof AppException)) throw new Error('Expected AppException');
    expect(error.code).toBe(ErrorCode.RATE_LIMITED);
    expect(error.retryAfterMs).toBe(1_800_000);
    expect(error.getPayload().message).toBe('error.otp.locked');
    expect(mailProducer.enqueueOtpEmail).not.toHaveBeenCalled();
  });

  it('reports the remaining lock time when verification is locked', async () => {
    cache.runScript.mockResolvedValueOnce([2, 1_800_000]);

    const error = await service
      .verifyOTP('user@example.com', '123456', OTPTypeEnum.CONFIRM_EMAIL)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppException);
    if (!(error instanceof AppException)) throw new Error('Expected AppException');
    expect(error.code).toBe(ErrorCode.RATE_LIMITED);
    expect(error.retryAfterMs).toBe(1_800_000);
    expect(error.getPayload().message).toBe('error.otp.locked');
  });

  it('throws the correct localized error for invalid, locked, and expired codes', async () => {
    cache.runScript
      .mockResolvedValueOnce([1, 0])
      .mockResolvedValueOnce([3, 4])
      .mockResolvedValueOnce([2, 3_600_000])
      .mockResolvedValueOnce([0, 0]);

    await expect(
      service.verifyOTP(
        'user@example.com',
        '123456',
        OTPTypeEnum.CONFIRM_EMAIL,
      ),
    ).resolves.toBeUndefined();
    await expectOtpException(
      service.verifyOTP(
        'user@example.com',
        '111111',
        OTPTypeEnum.CONFIRM_EMAIL,
      ),
      ErrorCode.OTP_INVALID,
      'error.otp.invalid',
    );
    await expectOtpException(
      service.verifyOTP(
        'user@example.com',
        '111111',
        OTPTypeEnum.CONFIRM_EMAIL,
      ),
      ErrorCode.RATE_LIMITED,
      'error.otp.locked',
    );
    await expectOtpException(
      service.verifyOTP(
        'user@example.com',
        '111111',
        OTPTypeEnum.CONFIRM_EMAIL,
      ),
      ErrorCode.OTP_EXPIRED,
      'error.otp.expired',
    );
  });

  it('rolls back and rethrows when OTP email enqueue fails', async () => {
    cache.runScript
      .mockResolvedValueOnce([1, 60_000])
      .mockResolvedValueOnce([1]);
    mailProducer.enqueueOtpEmail.mockRejectedValueOnce(
      new Error('queue unavailable'),
    );

    await expect(
      service.requestOTP('user@example.com', OTPTypeEnum.CONFIRM_EMAIL),
    ).rejects.toThrow('queue unavailable');
    expect(cache.runScript).toHaveBeenCalledTimes(2);
  });

  it('builds all script keys with the same cluster hash tag', async () => {
    cache.runScript.mockResolvedValueOnce([1, 60_000]);

    await service.requestOTP('user@example.com', OTPTypeEnum.CONFIRM_EMAIL);

    const [script, keys, args] = cache.runScript.mock.calls[0];
    expect(script.name).toBe('lua/request-otp.lua');
    expect(keys).toHaveLength(5);
    expect(args).toHaveLength(5);
    const tags = keys.map((key: string) => key.match(/\{([^}]+)\}/)?.[1]);
    expect(new Set(tags).size).toBe(1);
  });

  it('isolates scoped OTPs while preserving the unscoped key contract', async () => {
    const issuedCodes = new Map<string, string>();
    cache.runScript.mockImplementation(
      async (script, keys: readonly string[], args: readonly unknown[]) => {
        if (script === OTP_SCRIPTS.request) {
          issuedCodes.set(keys.join('|'), String(args[0]));
          return [1, 60_000];
        }
        if (script === OTP_SCRIPTS.verify) {
          return issuedCodes.get(keys.join('|')) === String(args[0])
            ? [1, 0]
            : [3, 0];
        }
        return [1];
      },
    );

    await service.requestOTP(
      'user@example.com',
      OTPTypeEnum.UPDATE_EMAIL,
      undefined,
      'challenge-one',
    );
    const otp = mailProducer.enqueueOtpEmail.mock.calls[0][0].OTP as string;

    await expect(
      service.verifyOTP(
        'user@example.com',
        otp,
        OTPTypeEnum.UPDATE_EMAIL,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID });
    await expect(
      service.verifyOTP(
        'user@example.com',
        otp,
        OTPTypeEnum.UPDATE_EMAIL,
        'challenge-two',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID });
    await expect(
      service.verifyOTP(
        'user@example.com',
        otp,
        OTPTypeEnum.UPDATE_EMAIL,
        'challenge-one',
      ),
    ).resolves.toBeUndefined();

    await service.requestOTP('unscoped@example.com', OTPTypeEnum.UPDATE_EMAIL);
    const unscopedOtp = mailProducer.enqueueOtpEmail.mock.calls[1][0].OTP as string;
    await expect(
      service.verifyOTP(
        'unscoped@example.com',
        unscopedOtp,
        OTPTypeEnum.UPDATE_EMAIL,
      ),
    ).resolves.toBeUndefined();
  });

  it('loads every OTP Lua script with a SHA-1 digest', () => {
    expect(OTP_SCRIPTS.request.sha).toMatch(/^[a-f0-9]{40}$/);
    expect(OTP_SCRIPTS.verify.sha).toMatch(/^[a-f0-9]{40}$/);
    expect(OTP_SCRIPTS.rollback.sha).toMatch(/^[a-f0-9]{40}$/);
    expect(OTP_SCRIPTS.acquireMailSlot.sha).toMatch(/^[a-f0-9]{40}$/);
    expect(OTP_SCRIPTS.rollbackMailSlot.sha).toMatch(/^[a-f0-9]{40}$/);
  });

  it('acquires and releases non-OTP mail dispatch slots with cluster hash tags', async () => {
    cache.runScript
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);

    const slot = await service.acquireMailSlot(
      'Victim@Example.com',
      'account-exists',
    );
    expect(slot).toMatchObject({
      cooldownKey: expect.stringMatching(/^otp:\{[^}]+\}:cooldown$/),
      resendKey: expect.stringMatching(/^otp:\{[^}]+\}:resend$/),
      token: expect.any(String),
    });

    const suppressed = await service.acquireMailSlot(
      'victim@example.com',
      'account-exists',
    );
    expect(suppressed).toBeNull();

    await service.releaseMailSlot(slot!);
    expect(cache.runScript).toHaveBeenNthCalledWith(
      3,
      OTP_SCRIPTS.rollbackMailSlot,
      [slot!.cooldownKey, slot!.resendKey],
      [slot!.token],
    );
  });
});

async function expectOtpException(
  promise: Promise<unknown>,
  code: ErrorCode,
  message: string,
): Promise<void> {
  const error = await promise.catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(AppException);
  if (!(error instanceof AppException)) throw new Error('Expected AppException');
  expect(error.code).toBe(code);
  expect(error.getPayload().message).toBe(message);
}
