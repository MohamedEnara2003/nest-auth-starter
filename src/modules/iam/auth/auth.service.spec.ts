import { createHash } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import type { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { SIGNUP_TOKEN_COOKIE_NAME } from '@infrastructure/cookies/cookie.constants.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import type { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { OTPTypeEnum } from '@common/enums/otp-type.enum.js';
import type { OtpService } from '@modules/iam/otp/otp.service.js';
import { RedisUnavailableError } from '@infrastructure/redis/redis.errors.js';
import { SignupService } from './services/signup.service.js';
import { AuthSessionIssuer } from './services/auth-session-issuer.service.js';

describe('SignupService workflow', () => {
  let service: SignupService;
  let otpService: {
    requestOTP: ReturnType<typeof vi.fn>;
    verifyOTP: ReturnType<typeof vi.fn>;
    acquireMailSlot: ReturnType<typeof vi.fn>;
    releaseMailSlot: ReturnType<typeof vi.fn>;
  };
  let pepperService: { hash: ReturnType<typeof vi.fn> };
  let redisKeyHasher: { digest: ReturnType<typeof vi.fn> };
  let cache: {
    set: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    buildKey: ReturnType<typeof vi.fn>;
    runScript: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
  };
  let cookieService: {
    set: ReturnType<typeof vi.fn>;
    setSignupToken: ReturnType<typeof vi.fn>;
    setRefreshToken: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
    clearSignupToken: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
  };
  let hashingService: {
    hash: ReturnType<typeof vi.fn>;
  };
  let sessionsService: {
    createSession: ReturnType<typeof vi.fn>;
    revokeSession: ReturnType<typeof vi.fn>;
  };
  let authState: {
    setActiveJtiUnlessRevoked: ReturnType<typeof vi.fn>;
    deleteActive: ReturnType<typeof vi.fn>;
  };
  let jwt: { issueAccessToken: ReturnType<typeof vi.fn> };
  let config: {
    getOrThrow: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
  };

  let mailProducer: { enqueueAccountExistsEmail: ReturnType<typeof vi.fn> };
  let usersService: {
    findByNormalizedEmail: ReturnType<typeof vi.fn>;
    createUser: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    otpService = {
      requestOTP: vi.fn(),
      verifyOTP: vi.fn(),
      acquireMailSlot: vi.fn().mockResolvedValue({
        cooldownKey: 'otp:{id}:cooldown',
        resendKey: 'otp:{id}:resend',
        token: 'slot-token',
      }),
      releaseMailSlot: vi.fn().mockResolvedValue(undefined),
    };
    pepperService = {
      hash: vi.fn((_purpose: HashPurpose, value: string) => ({
        hash: Buffer.from(`hashed:${value}`),
        version: 1,
      })),
    };
    redisKeyHasher = {
      digest: vi.fn((_purpose: HashPurpose, value: string) =>
        Buffer.from(`hashed:${value}`).toString('hex'),
      ),
    };
    cache = {
      set: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(),
      buildKey: vi.fn(
        (_key: string, namespace: string) => `${namespace}:claim`,
      ),
      runScript: vi.fn().mockResolvedValue(1),
      del: vi.fn().mockResolvedValue(undefined),
    };
    cookieService = {
      set: vi.fn(),
      setSignupToken: vi.fn(),
      setRefreshToken: vi.fn(),
      clear: vi.fn(),
      clearSignupToken: vi.fn(),
      get: vi.fn(),
    };
    sessionsService = {
      createSession: vi.fn().mockResolvedValue({
        id: 'session-id',
        expiresAt: new Date(Date.now() + 7 * 86400_000),
      }),
      revokeSession: vi.fn().mockResolvedValue(undefined),
    };
    authState = {
      setActiveJtiUnlessRevoked: vi.fn().mockResolvedValue(true),
      deleteActive: vi.fn().mockResolvedValue(undefined),
    };
    jwt = {
      issueAccessToken: vi.fn().mockResolvedValue({
        token: 'access-token',
        jti: 'jti',
        expiresAt: new Date(Date.now() + 600_000),
      }),
    };
    hashingService = {
      hash: vi.fn().mockResolvedValue({
        hash: 'argon2-password-hash',
        pepperVersion: 1,
      }),
    };
    mailProducer = { enqueueAccountExistsEmail: vi.fn() };
    usersService = {
      createUser: vi.fn().mockResolvedValue({ id: 'user-id' }),
      findByNormalizedEmail: vi.fn().mockResolvedValue(null),
    };
    config = {
      getOrThrow: vi.fn(
        (key: string) =>
          ({
            JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
            SESSION_ABSOLUTE_TTL: '30d',
            NODE_ENV: 'development',
            COOKIE_SECURE: false,
            COOKIE_NAME: 'iam_rt',
          })[key],
      ),
      get: vi.fn(() => undefined),
    };
    const authSessionIssuer = new AuthSessionIssuer(
      sessionsService as never,
      jwt as never,
      config as never,
      pepperService as never,
      authState as never,
      cookieService as never,
      {
        error: vi.fn(),
      } as never,
    );

    service = new SignupService(
      otpService as unknown as OtpService,
      redisKeyHasher as unknown as RedisKeyHasherService,
      hashingService as never,
      cache as unknown as CacheService,
      cookieService as never,
      {
        runInTransaction: vi.fn(async (work: (manager: unknown) => unknown) =>
          work({}),
        ),
      } as never,
      usersService as never,
      {
        createCredential: vi.fn().mockResolvedValue({ id: 'credential-id' }),
      } as never,
      mailProducer as never,
      authSessionIssuer,
      {
        recordInTransaction: vi.fn().mockResolvedValue(undefined),
        recordBestEffort: vi.fn().mockResolvedValue(undefined),
        emitPostTx: vi.fn(),
      } as never,
    );
  });

  it('returns the same response for registered and unregistered emails without issuing an OTP', async () => {
    const result = { status: 'sent' as const, cooldownMs: 0 };

    // Registered: the notification job is enqueued and no OTP/signup token is created.
    usersService.findByNormalizedEmail.mockResolvedValue({
      id: 'user-id',
      displayName: 'integration user',
    });
    const registered = await service.signupStart('user@example.com');
    expect(registered).toEqual(result);
    expect(mailProducer.enqueueAccountExistsEmail).toHaveBeenCalledWith({
      email: 'user@example.com',
      userName: 'integration user',
    });
    expect(otpService.requestOTP).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
    expect(cookieService.set).not.toHaveBeenCalled();

    // Unregistered: the same response shape, with the OTP path instead.
    usersService.findByNormalizedEmail.mockResolvedValue(null);
    otpService.requestOTP.mockResolvedValue({
      status: 'sent',
      cooldownMs: 60_000,
    });
    const unregistered = await service.signupStart(' User@Example.com ');
    expect(unregistered).toEqual(result);
    expect(otpService.requestOTP).toHaveBeenCalledWith(
      'user@example.com',
      OTPTypeEnum.CONFIRM_EMAIL,
    );
    expect(mailProducer.enqueueAccountExistsEmail).toHaveBeenCalledTimes(1);
  });

  it('keeps signup-start output uniform when the OTP cooldown is active', async () => {
    otpService.requestOTP.mockRejectedValue(
      AppException.tooManyRequests(ErrorCode.RATE_LIMITED),
    );

    await expect(service.signupStart('new@example.com')).resolves.toEqual({
      status: 'sent',
      cooldownMs: 0,
    });
  });

  it.each([true, false])(
    'applies a uniform minimum response duration to signup start (registered=%s)',
    async (registered) => {
      if (registered) {
        usersService.findByNormalizedEmail.mockResolvedValue({
          id: 'user-id',
          displayName: 'Existing',
        });
      } else {
        usersService.findByNormalizedEmail.mockResolvedValue(null);
        otpService.requestOTP.mockResolvedValue({
          status: 'sent',
          cooldownMs: 60_000,
        });
      }

      const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      try {
        await expect(service.signupStart('user@example.com')).resolves.toEqual({
          status: 'sent',
          cooldownMs: 0,
        });
        expect(timeoutSpy).toHaveBeenCalledTimes(1);
        expect(timeoutSpy.mock.calls[0][1]).toBeGreaterThan(150);
      } finally {
        timeoutSpy.mockRestore();
      }
    },
  );

  it('uses the same signup verification error for absent, invalid, and locked OTPs', async () => {
    const results: Array<{ status: number; response: unknown }> = [];
    for (const code of [
      ErrorCode.OTP_EXPIRED,
      ErrorCode.OTP_INVALID,
      ErrorCode.RATE_LIMITED,
    ]) {
      otpService.verifyOTP.mockRejectedValueOnce(
        code === ErrorCode.RATE_LIMITED
          ? AppException.tooManyRequests(code)
          : AppException.badRequest(code),
      );
      const error = await service
        .signupVerify(
          'user@example.com',
          '123456',
          'browser',
          {} as FastifyReply,
        )
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AppException);
      const exception = error as AppException;
      results.push({
        status: exception.getStatus(),
        response: exception.getResponse(),
      });
    }

    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toEqual(results[2]);
    expect(results[0].status).toBe(400);
  });

  it('uses the OTP service for signup start and resend on an unregistered email', async () => {
    const result = { status: 'sent' as const, cooldownMs: 0 };
    otpService.requestOTP.mockResolvedValue({
      status: 'sent',
      cooldownMs: 60_000,
    });

    await expect(service.signupStart('user@example.com')).resolves.toEqual(
      result,
    );
    await expect(service.signupResend('user@example.com')).resolves.toEqual(
      result,
    );
    expect(otpService.requestOTP).toHaveBeenNthCalledWith(
      1,
      'user@example.com',
      OTPTypeEnum.CONFIRM_EMAIL,
    );
    expect(otpService.requestOTP).toHaveBeenNthCalledWith(
      2,
      'user@example.com',
      OTPTypeEnum.CONFIRM_EMAIL,
    );
  });

  it('verifies OTP before caching hashed signup-token metadata and setting a secure cookie', async () => {
    const reply = {} as FastifyReply;
    const userAgent = 'test-browser/1.0';

    await service.signupVerify(
      ' User@Example.com ',
      '123456',
      userAgent,
      reply,
    );

    const [, rawToken] = redisKeyHasher.digest.mock.calls[0];
    const expectedTokenHash = Buffer.from(`hashed:${rawToken}`).toString('hex');
    expect(otpService.verifyOTP).toHaveBeenCalledWith(
      ' User@Example.com ',
      '123456',
      OTPTypeEnum.CONFIRM_EMAIL,
    );
    expect(redisKeyHasher.digest).toHaveBeenCalledWith(
      HashPurpose.SIGNUP_TOKEN,
      rawToken,
    );
    expect(cache.set).toHaveBeenCalledWith(
      expectedTokenHash,
      {
        email: 'user@example.com',
        uaHash: createHash('sha256').update(userAgent).digest('hex'),
      },
      {
        ttlSeconds: 900,
        namespace: REDIS_PREFIXES.SIGNUP_TOKEN,
        jitterSeconds: 0,
      },
    );
    expect(cache.set.mock.calls[0][0]).not.toBe(rawToken);
    expect(cookieService.setSignupToken).toHaveBeenCalledWith(
      reply,
      rawToken,
    );
  });

  it('does not issue a signup token when OTP verification fails', async () => {
    otpService.verifyOTP.mockRejectedValue(new Error('invalid OTP'));

    await expect(
      service.signupVerify(
        'user@example.com',
        '123456',
        'test-browser/1.0',
        {} as FastifyReply,
      ),
    ).rejects.toThrow('invalid OTP');
    expect(redisKeyHasher.digest).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
  });

  it('accepts a signup token only when cached and bound to the request user-agent', async () => {
    const signupToken = 'raw-signup-token';
    const userAgent = 'test-browser/1.0';
    const reply = {
      request: { cookies: { [SIGNUP_TOKEN_COOKIE_NAME]: signupToken } },
    } as unknown as FastifyReply;
    const uaHash = createHash('sha256').update(userAgent).digest('hex');
    cache.get.mockResolvedValue({ email: 'user@example.com', uaHash });
    cookieService.get.mockReturnValue(signupToken);

    await expect(
      service.signupComplete(
        { password: 'a-valid-password' },
        { userAgent } as never,
        reply,
      ),
    ).resolves.toMatchObject({ accessToken: 'access-token' });
    expect(authState.setActiveJtiUnlessRevoked).toHaveBeenCalledWith(
      'session-id',
      'jti',
      expect.any(Number),
    );
    expect(cookieService.setRefreshToken).toHaveBeenCalledWith(
      reply,
      expect.stringMatching(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
      expect.any(Date),
    );
    expect(cookieService.clearSignupToken).toHaveBeenCalledWith(reply);
    expect(redisKeyHasher.digest).toHaveBeenCalledWith(
      HashPurpose.SIGNUP_TOKEN,
      signupToken,
    );
    expect(cache.get).toHaveBeenCalledWith(
      Buffer.from(`hashed:${signupToken}`).toString('hex'),
      REDIS_PREFIXES.SIGNUP_TOKEN,
    );
  });

  it('rejects a missing or expired signup token', async () => {
    const signupToken = 'raw-signup-token';
    const reply = {
      request: { cookies: { [SIGNUP_TOKEN_COOKIE_NAME]: signupToken } },
    } as unknown as FastifyReply;
    cache.get.mockResolvedValue(null);
    cookieService.get.mockReturnValue(signupToken);

    await expect(
      service.signupComplete(
        { password: 'a-valid-password' },
        { userAgent: 'test-browser/1.0' } as never,
        reply,
      ),
    ).rejects.toMatchObject({ code: 'AUTH_TOKEN_INVALID' });
  });

  it('rejects a signup token when the user-agent hash does not match', async () => {
    const signupToken = 'raw-signup-token';
    const reply = {
      request: { cookies: { [SIGNUP_TOKEN_COOKIE_NAME]: signupToken } },
    } as unknown as FastifyReply;
    cache.get.mockResolvedValue({
      email: 'user@example.com',
      uaHash: createHash('sha256').update('original-browser/1.0').digest('hex'),
    });
    cookieService.get.mockReturnValue(signupToken);

    await expect(
      service.signupComplete(
        { password: 'a-valid-password' },
        { userAgent: 'different-browser/1.0' } as never,
        reply,
      ),
    ).rejects.toMatchObject({ code: 'AUTH_TOKEN_INVALID' });
  });

  it('rejects cached signup data without a user-agent hash', async () => {
    const signupToken = 'raw-signup-token';
    const reply = {
      request: { cookies: { [SIGNUP_TOKEN_COOKIE_NAME]: signupToken } },
    } as unknown as FastifyReply;
    cache.get.mockResolvedValue({ email: 'user@example.com' });
    cookieService.get.mockReturnValue(signupToken);

    await expect(
      service.signupComplete(
        { password: 'a-valid-password' },
        { userAgent: 'test-browser/1.0' } as never,
        reply,
      ),
    ).rejects.toMatchObject({ code: 'AUTH_TOKEN_INVALID' });
  });

  it('rejects a missing signup-token cookie', async () => {
    const reply = {
      request: { cookies: {} },
    } as unknown as FastifyReply;

    await expect(
      service.signupComplete(
        { password: 'a-valid-password' },
        { userAgent: 'test-browser/1.0' } as never,
        reply,
      ),
    ).rejects.toMatchObject({ code: 'AUTH_TOKEN_INVALID' });
    expect(cache.get).not.toHaveBeenCalled();
  });

  it('revokes the committed session and returns 503 when auth-state storage fails', async () => {
    const signupToken = 'raw-signup-token';
    const reply = {
      request: { cookies: { [SIGNUP_TOKEN_COOKIE_NAME]: signupToken } },
    } as unknown as FastifyReply;
    cache.get.mockResolvedValue({
      email: 'user@example.com',
      uaHash: createHash('sha256').update('test-browser/1.0').digest('hex'),
    });
    cookieService.get.mockReturnValue(signupToken);
    authState.setActiveJtiUnlessRevoked.mockRejectedValue(
      new RedisUnavailableError('write', new Error('Redis unavailable')),
    );

    await expect(
      service.signupComplete(
        { password: 'a-valid-password' },
        { userAgent: 'test-browser/1.0' } as never,
        reply,
      ),
    ).rejects.toMatchObject({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'session-id',
      expect.any(String),
    );
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
  });

  it('compensates a committed session when active-JTI activation is refused', async () => {
    const signupToken = 'raw-signup-token';
    const reply = {
      request: { cookies: { [SIGNUP_TOKEN_COOKIE_NAME]: signupToken } },
    } as unknown as FastifyReply;
    cache.get.mockResolvedValue({
      email: 'user@example.com',
      uaHash: createHash('sha256').update('test-browser/1.0').digest('hex'),
    });
    cookieService.get.mockReturnValue(signupToken);
    authState.setActiveJtiUnlessRevoked.mockResolvedValue(false);

    await expect(
      service.signupComplete(
        { password: 'a-valid-password' },
        { userAgent: 'test-browser/1.0' } as never,
        reply,
      ),
    ).rejects.toMatchObject({
      status: 401,
      code: ErrorCode.AUTH_SESSION_ACTIVATION_FAILED,
    });
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'session-id',
      expect.any(String),
    );
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
  });

  it('preserves a cookie-write error when signup session compensation fails', async () => {
    const signupToken = 'raw-signup-token';
    const reply = {
      request: { cookies: { [SIGNUP_TOKEN_COOKIE_NAME]: signupToken } },
    } as unknown as FastifyReply;
    const cookieError = new Error('cookie write failed');
    cache.get.mockResolvedValue({
      email: 'user@example.com',
      uaHash: createHash('sha256').update('test-browser/1.0').digest('hex'),
    });
    cookieService.get.mockReturnValue(signupToken);
    cookieService.setRefreshToken.mockImplementation(() => {
      throw cookieError;
    });
    sessionsService.revokeSession.mockRejectedValue(
      new Error('session compensation failed'),
    );

    const error = await service
      .signupComplete(
        { password: 'a-valid-password' },
        { userAgent: 'test-browser/1.0' } as never,
        reply,
      )
      .catch((caught: unknown) => caught);

    expect(error).toBe(cookieError);
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'session-id',
      expect.any(String),
    );
    expect(cookieService.clearSignupToken).not.toHaveBeenCalled();
  });

  it('caps AccountExists emails to 1 per 60s cooldown and 5 per hour across repeated signupStart/signupResend calls while returning uniform responses', async () => {
    vi.useFakeTimers();
    try {
      usersService.findByNormalizedEmail.mockResolvedValue({
        id: 'existing-user-id',
        displayName: 'Existing User',
      });

      const cooldownUntilByKey = new Map<string, number>();
      const resendStateByKey = new Map<string, { count: number; expiresAt: number }>();
      const slotTokenByKey = new Map<string, string>();

      (otpService as Record<string, unknown>).acquireMailSlot = vi.fn(
        async (email: string, purpose: string) => {
          const now = Date.now();
          const key = `${email.trim().toLowerCase()}:${purpose}`;
          const cooldownUntil = cooldownUntilByKey.get(key) ?? 0;
          if (cooldownUntil > now) return null;

          const existingWindow = resendStateByKey.get(key);
          const windowState =
            !existingWindow || existingWindow.expiresAt <= now
              ? { count: 0, expiresAt: now + 3_600_000 }
              : existingWindow;
          windowState.count += 1;
          resendStateByKey.set(key, windowState);
          if (windowState.count > 5) return null;

          const token = `tok-${now}-${windowState.count}`;
          cooldownUntilByKey.set(key, now + 60_000);
          slotTokenByKey.set(key, token);
          return { cooldownKey: `${key}:cd`, resendKey: `${key}:rs`, token };
        },
      );
      (otpService as Record<string, unknown>).releaseMailSlot = vi.fn();

      // 10 calls within 60s (5 signupStart + 5 signupResend) -> only 1 email enqueued
      for (let i = 0; i < 10; i++) {
        const call =
          i % 2 === 0
            ? service.signupStart('Existing@Example.com')
            : service.signupResend('Existing@Example.com');
        await vi.advanceTimersByTimeAsync(250);
        await expect(call).resolves.toEqual({ status: 'sent', cooldownMs: 0 });
      }
      expect(mailProducer.enqueueAccountExistsEmail).toHaveBeenCalledTimes(1);

      // Advance past 60s cooldown 6 more times within the same 3600s window -> capped at 5 total
      for (let windowIdx = 0; windowIdx < 6; windowIdx++) {
        await vi.advanceTimersByTimeAsync(61_000);
        const call = service.signupStart('existing@example.com');
        await vi.advanceTimersByTimeAsync(250);
        await expect(call).resolves.toEqual({ status: 'sent', cooldownMs: 0 });
      }
      expect(mailProducer.enqueueAccountExistsEmail).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });
});
