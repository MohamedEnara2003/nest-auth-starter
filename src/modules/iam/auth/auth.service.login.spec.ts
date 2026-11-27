import { createHash } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { DeviceTypeEnum } from '@common/enums/device.enum.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { JWT_ACCESS_TTL_SECONDS } from '@infrastructure/jwt/jwt.constants.js';
import { RedisUnavailableError } from '@infrastructure/redis/redis.errors.js';
import { LoginService } from './services/login.service.js';
import { AuthSessionIssuer } from './services/auth-session-issuer.service.js';

const deviceInfo: IDeviceInfo = {
  deviceId: 'device-123456',
  ipAddress: '203.0.113.9',
  userAgent: 'login-test-browser/1.0',
  browser: 'Test',
  operatingSystem: 'Test',
  deviceType: DeviceTypeEnum.DESKTOP,
};

async function initializeDummyHash(service: LoginService): Promise<void> {
  await service.onModuleInit();
}

describe('LoginService', () => {
  let service: LoginService;
  let hashingService: {
    hash: ReturnType<typeof vi.fn>;
    verify: ReturnType<typeof vi.fn>;
    verifyCredential: ReturnType<typeof vi.fn>;
  };
  let pepperService: {
    currentVersion: number;
    hash: ReturnType<typeof vi.fn>;
  };
  let jwt: { issueAccessToken: ReturnType<typeof vi.fn> };
  let config: { getOrThrow: ReturnType<typeof vi.fn> };
  let transactionService: {
    runInTransaction: ReturnType<typeof vi.fn>;
  };
  let usersService: {
    findByNormalizedEmail: ReturnType<typeof vi.fn>;
    findUserById: ReturnType<typeof vi.fn>;
    recordLogin: ReturnType<typeof vi.fn>;
  };
  let credentialRepo: {
    findByUserId: ReturnType<typeof vi.fn>;
    updatePasswordHash: ReturnType<typeof vi.fn>;
  };
  let sessionsService: {
    createSession: ReturnType<typeof vi.fn>;
    revokeSession: ReturnType<typeof vi.fn>;
    enforceActiveSessionLimit: ReturnType<typeof vi.fn>;
    lockUserSessions: ReturnType<typeof vi.fn>;
    enforceActiveSessionLimitInTransaction: ReturnType<typeof vi.fn>;
  };
  let authState: {
    setActiveJtiUnlessRevoked: ReturnType<typeof vi.fn>;
  };
  let loginAttempts: {
    isLocked: ReturnType<typeof vi.fn>;
    recordFailure: ReturnType<typeof vi.fn>;
    reset: ReturnType<typeof vi.fn>;
  };
  let loginChallenges: {
    create: ReturnType<typeof vi.fn>;
    claim: ReturnType<typeof vi.fn>;
    consume: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
    discard: ReturnType<typeof vi.fn>;
  };
  let totpService: {
    hasActiveCredential: ReturnType<typeof vi.fn>;
    verifyUserTotp: ReturnType<typeof vi.fn>;
    consumeRecoveryCode: ReturnType<typeof vi.fn>;
  };
  let mailProducer: {
    enqueueTwoFactorNotice: ReturnType<typeof vi.fn>;
  };
  let cookieService: { setRefreshToken: ReturnType<typeof vi.fn> };
  let logger: {
    authEvent: ReturnType<typeof vi.fn>;
    securityEvent: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
  };
  let authAudit: {
    recordInTransaction: ReturnType<typeof vi.fn>;
    emitPostTx: ReturnType<typeof vi.fn>;
  };
  let reply: FastifyReply;

  const activeUser = {
    id: 'user-id',
    email: 'user@example.com',
    displayName: 'User',
    status: 'active',
    emailVerifiedAt: new Date('2025-01-01T00:00:00.000Z'),
    role: 'user',
    twoFactorEnabled: false,
  };
  const credential = {
    userId: 'user-id',
    passwordHash: 'stored-hash',
    pepperVersion: 1,
  };

  beforeEach(() => {
    hashingService = {
      hash: vi.fn().mockResolvedValue({
        hash: 'rehash-dummy',
        pepperVersion: 2,
      }),
      verify: vi.fn().mockResolvedValue(true),
      verifyCredential: vi
        .fn()
        .mockResolvedValue({ valid: true, needsRehash: false }),
    };
    pepperService = {
      currentVersion: 2,
      hash: vi.fn((_purpose: HashPurpose, value: string) => ({
        hash: Buffer.from(`hashed:${value}`),
        version: 2,
      })),
    };
    jwt = {
      issueAccessToken: vi.fn().mockResolvedValue({
        token: 'access-token',
        jti: 'jti',
        expiresAt: new Date(Date.now() + 600_000),
      }),
    };
    config = {
      getOrThrow: vi.fn(
        (key: string) =>
          ({
            JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
            SESSION_ABSOLUTE_TTL: '30d',
            MAX_ACTIVE_SESSIONS: 10,
          })[key],
      ),
    };
    transactionService = {
      runInTransaction: vi.fn(async (work: (manager: unknown) => unknown) =>
        work({}),
      ),
    };
    usersService = {
      findByNormalizedEmail: vi.fn().mockResolvedValue(activeUser),
      findUserById: vi.fn().mockResolvedValue(activeUser),
      recordLogin: vi.fn().mockResolvedValue(undefined),
    };
    credentialRepo = {
      findByUserId: vi.fn().mockResolvedValue(credential),
      updatePasswordHash: vi.fn().mockResolvedValue(true),
    };
    sessionsService = {
      createSession: vi.fn().mockResolvedValue({
        id: 'session-id',
        expiresAt: new Date(Date.now() + 7 * 86400_000),
      }),
      revokeSession: vi.fn().mockResolvedValue(undefined),
      enforceActiveSessionLimit: vi.fn().mockResolvedValue([]),
      lockUserSessions: vi.fn().mockResolvedValue(undefined),
      enforceActiveSessionLimitInTransaction: vi.fn().mockResolvedValue([]),
    };
    authState = { setActiveJtiUnlessRevoked: vi.fn().mockResolvedValue(true) };
    loginAttempts = {
      isLocked: vi
        .fn()
        .mockResolvedValue({ locked: false, lockRemainingMs: 0, failures: 0 }),
      recordFailure: vi
        .fn()
        .mockResolvedValue({ locked: false, lockRemainingMs: 0, failures: 1 }),
      reset: vi.fn().mockResolvedValue(undefined),
    };
    loginChallenges = {
      create: vi.fn().mockResolvedValue({
        challengeId: 'login-challenge-id',
        expiresAt: new Date(Date.now() + 300_000),
      }),
      claim: vi.fn(),
      consume: vi.fn(),
      release: vi.fn().mockResolvedValue(undefined),
      discard: vi.fn(),
    };
    totpService = {
      hasActiveCredential: vi.fn().mockResolvedValue(true),
      verifyUserTotp: vi.fn().mockResolvedValue(undefined),
      consumeRecoveryCode: vi.fn().mockResolvedValue(9),
    };
    mailProducer = {
      enqueueTwoFactorNotice: vi.fn().mockResolvedValue(undefined),
    };
    cookieService = { setRefreshToken: vi.fn() };
    logger = {
      authEvent: vi.fn(),
      securityEvent: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
    };
    reply = { request: { cookies: {} } } as unknown as FastifyReply;

    const authSessionIssuer = new AuthSessionIssuer(
      sessionsService as never,
      jwt as never,
      config as never,
      pepperService as never,
      authState as never,
      cookieService as never,
      logger as never,
    );
    authAudit = {
      recordInTransaction: vi.fn().mockResolvedValue(undefined),
      emitPostTx: vi.fn(),
    };
    service = new LoginService(
      usersService as never,
      credentialRepo as never,
      hashingService as never,
      pepperService as never,
      loginAttempts as never,
      logger as never,
      config as never,
      transactionService as never,
      sessionsService as never,
      authSessionIssuer,
      loginChallenges as never,
      totpService as never,
      mailProducer as never,
      authAudit as never,
    );
  });

  const login = (email = ' User@Example.com ', password = 'correct password') =>
    service.login({ email, password }, deviceInfo, reply);

  it('normalizes the email, creates one session and sets the refresh cookie', async () => {
    await expect(login()).resolves.toMatchObject({
      accessToken: 'access-token',
      expiresInSeconds: JWT_ACCESS_TTL_SECONDS,
    });

    expect(usersService.findByNormalizedEmail).toHaveBeenCalledWith(
      'user@example.com',
    );
    expect(sessionsService.createSession).toHaveBeenCalledTimes(1);
    expect(sessionsService.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-id',
        refreshTokenHash: expect.any(Buffer),
        refreshTokenLocator: expect.any(String),
        deviceInfo,
      }),
      {},
    );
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
    expect(loginAttempts.reset).toHaveBeenCalledWith('user@example.com');
    expect(sessionsService.lockUserSessions).toHaveBeenCalledWith(
      'user-id',
      {},
    );
    expect(
      sessionsService.enforceActiveSessionLimitInTransaction,
    ).toHaveBeenCalledWith(
      'user-id',
      10,
      {},
    );
  });

  it('creates a scoped login challenge without OtpService for TOTP-enabled users before session issuance', async () => {
    usersService.findByNormalizedEmail.mockResolvedValue({
      ...activeUser,
      twoFactorEnabled: true,
    });

    await expect(login()).resolves.toMatchObject({
      requiresVerification: true,
      challengeId: 'login-challenge-id',
    });

    expect(totpService.hasActiveCredential).toHaveBeenCalledWith('user-id');
    expect(loginChallenges.create).toHaveBeenCalledWith(
      'user-id',
      createHash('sha256').update(deviceInfo.userAgent).digest('hex'),
    );
    expect(transactionService.runInTransaction).not.toHaveBeenCalled();
    expect(sessionsService.createSession).not.toHaveBeenCalled();
    expect(authState.setActiveJtiUnlessRevoked).not.toHaveBeenCalled();
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
    expect(loginAttempts.reset).not.toHaveBeenCalled();
    expect(authAudit.emitPostTx).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'login_challenge_issued',
        userId: 'user-id',
        metadata: { primaryMethod: 'password' },
      }),
    );
  });

  it('fails closed without incrementing loginAttempts when twoFactorEnabled=true has no TOTP credential row', async () => {
    usersService.findByNormalizedEmail.mockResolvedValue({
      ...activeUser,
      twoFactorEnabled: true,
    });
    totpService.hasActiveCredential.mockResolvedValue(false);

    await expect(login()).rejects.toMatchObject({
      status: 401,
      code: ErrorCode.AUTH_INVALID_CREDENTIALS,
    });

    expect(loginAttempts.recordFailure).not.toHaveBeenCalled();
    expect(loginChallenges.create).not.toHaveBeenCalled();
    expect(sessionsService.createSession).not.toHaveBeenCalled();
    expect(authAudit.emitPostTx).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'totp_credential_missing',
        userId: 'user-id',
        metadata: { flow: 'password' },
      }),
    );
  });

  it('verifies TOTP inside the session transaction, consumes the challenge in beforeActivation, and releases claim on failure', async () => {
    const twoFactorUser = {
      ...activeUser,
      locale: 'en',
      twoFactorEnabled: true,
    };
    usersService.findUserById.mockResolvedValue(twoFactorUser);
    loginChallenges.claim.mockResolvedValue({
      claimId: 'claim-1',
      state: {
        userId: 'user-id',
        userAgentHash: createHash('sha256')
          .update(deviceInfo.userAgent)
          .digest('hex'),
        issuedAt: new Date().toISOString(),
      },
    });
    loginChallenges.consume.mockResolvedValue(true);

    const events: string[] = [];
    totpService.verifyUserTotp.mockImplementation(async () => {
      events.push('totp');
    });
    sessionsService.createSession.mockImplementation(async () => {
      events.push('session');
      return {
        id: 'session-id',
        expiresAt: new Date(Date.now() + 7 * 86400_000),
      };
    });
    loginChallenges.consume.mockImplementation(async () => {
      events.push('consume');
      return true;
    });

    await expect(
      service.verifyLogin(
        { challengeId: 'challenge-1', code: '123456' },
        deviceInfo,
        reply,
      ),
    ).resolves.toMatchObject({ accessToken: 'access-token' });

    expect(events).toEqual(['totp', 'session', 'consume']);
    expect(loginChallenges.release).not.toHaveBeenCalled();

    // Missing credential between challenge issue and verify fails closed and releases claim
    totpService.hasActiveCredential.mockResolvedValueOnce(false);
    await expect(
      service.verifyLogin(
        { challengeId: 'challenge-1', code: '123456' },
        deviceInfo,
        reply,
      ),
    ).rejects.toMatchObject({
      status: 401,
      code: ErrorCode.AUTH_INVALID_CREDENTIALS,
    });
    expect(loginChallenges.release).toHaveBeenCalledWith(
      'challenge-1',
      'claim-1',
    );
  });

  it('verifies recovery code, preserves existing sessions, and enqueues recovery_used notice even if notice enqueue fails', async () => {
    const twoFactorUser = {
      ...activeUser,
      locale: 'ar',
      twoFactorEnabled: true,
    };
    usersService.findUserById.mockResolvedValue(twoFactorUser);
    loginChallenges.claim.mockResolvedValue({
      claimId: 'claim-2',
      state: {
        userId: 'user-id',
        userAgentHash: createHash('sha256')
          .update(deviceInfo.userAgent)
          .digest('hex'),
        issuedAt: new Date().toISOString(),
      },
    });
    loginChallenges.consume.mockResolvedValue(true);
    totpService.consumeRecoveryCode.mockResolvedValue(2);

    await expect(
      service.verifyLoginRecovery(
        { challengeId: 'challenge-2', recoveryCode: 'ABCD-EFGH-JKMN-PQRS' },
        deviceInfo,
        reply,
      ),
    ).resolves.toMatchObject({ accessToken: 'access-token' });

    expect(totpService.consumeRecoveryCode).toHaveBeenCalledWith(
      'user-id',
      'ABCD-EFGH-JKMN-PQRS',
      {},
    );
    expect(sessionsService.revokeSession).not.toHaveBeenCalled();
    expect(mailProducer.enqueueTwoFactorNotice).toHaveBeenCalledWith({
      email: 'user@example.com',
      userName: 'User',
      variant: 'recovery_used',
      remainingCodesCount: 2,
      lang: 'ar',
    });

    // Mail failure post-commit does not roll back or fail login
    mailProducer.enqueueTwoFactorNotice.mockRejectedValueOnce(
      new Error('mail down'),
    );
    await expect(
      service.verifyLoginRecovery(
        { challengeId: 'challenge-2', recoveryCode: 'WXYZ-2345-6789-ABCD' },
        deviceInfo,
        reply,
      ),
    ).resolves.toMatchObject({ accessToken: 'access-token' });
    expect(logger.securityEvent).toHaveBeenCalledWith(
      'auth.recovery_notice_failed',
      expect.objectContaining({ userId: 'user-id', reason: 'Error' }),
      'error',
    );
  });

  it('revokes sessions evicted inside the login transaction through the standard path', async () => {
    sessionsService.enforceActiveSessionLimitInTransaction.mockResolvedValue([
      'old-session-id',
    ]);

    await login();

    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'old-session-id',
      'max_sessions_exceeded',
      'user-id',
    );
  });

  it('returns the identical 401 for unknown email, wrong password and suspended user', async () => {
    await initializeDummyHash(service);
    const capture = async () => {
      const error = await login().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AppException);
      const exception = error as AppException;
      return { status: exception.getStatus(), payload: exception.getPayload() };
    };

    usersService.findByNormalizedEmail.mockResolvedValueOnce(null);
    const unknown = await capture();

    usersService.findByNormalizedEmail.mockResolvedValueOnce(activeUser);
    hashingService.verifyCredential.mockResolvedValueOnce({
      valid: false,
      needsRehash: false,
    });
    const wrongPassword = await capture();

    usersService.findByNormalizedEmail.mockResolvedValueOnce({
      ...activeUser,
      status: 'suspended',
    });
    const suspended = await capture();

    usersService.findByNormalizedEmail.mockResolvedValueOnce({
      ...activeUser,
      emailVerifiedAt: null,
    });
    const unverified = await capture();

    expect(unknown.status).toBe(401);
    expect(unknown).toEqual(wrongPassword);
    expect(unknown).toEqual(suspended);
    expect(unknown).toEqual(unverified);
    expect(unknown.payload.code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
  });

  it('verifies against the dummy hash for unknown identifiers', async () => {
    await initializeDummyHash(service);
    usersService.findByNormalizedEmail.mockResolvedValue(null);

    await expect(login()).rejects.toBeInstanceOf(AppException);

    expect(hashingService.verify).toHaveBeenCalledWith(
      'correct password',
      expect.any(String),
      2,
    );
    expect(credentialRepo.findByUserId).not.toHaveBeenCalled();
  });

  it('precomputes the dummy password hash during module initialization', async () => {
    await initializeDummyHash(service);
    expect(hashingService.hash).toHaveBeenCalledOnce();

    usersService.findByNormalizedEmail.mockResolvedValue(null);
    await expect(login()).rejects.toBeInstanceOf(AppException);

    expect(hashingService.hash).toHaveBeenCalledOnce();
    expect(hashingService.verify).toHaveBeenCalledWith(
      'correct password',
      'rehash-dummy',
      2,
    );
  });

  it('propagates Argon2 verification failures for unknown identifiers', async () => {
    await initializeDummyHash(service);
    usersService.findByNormalizedEmail.mockResolvedValue(null);
    hashingService.verify.mockRejectedValue(
      new Error('argon2 queue unavailable'),
    );

    await expect(login()).rejects.toThrow('argon2 queue unavailable');
  });

  it('rejects oversized passwords before any hashing work', async () => {
    await expect(login('user@example.com', 'x'.repeat(257))).rejects.toBeInstanceOf(
      AppException,
    );

    expect(hashingService.verifyCredential).not.toHaveBeenCalled();
    expect(hashingService.verify).not.toHaveBeenCalled();
  });

  it('verifies a dummy password for locked identifiers and keeps the generic 401', async () => {
    await initializeDummyHash(service);
    hashingService.verifyCredential.mockResolvedValue({
      valid: false,
      needsRehash: false,
    });
    const wrongPassword = await login().catch((error: unknown) => error);

    hashingService.verifyCredential.mockClear();
    loginAttempts.isLocked.mockResolvedValue({
      locked: true,
      lockRemainingMs: 30_000,
      failures: 5,
    });

    const locked = await login().catch((error: unknown) => error);
    expect(locked).toBeInstanceOf(AppException);
    expect((locked as AppException).getStatus()).toBe(
      (wrongPassword as AppException).getStatus(),
    );
    expect((locked as AppException).getPayload()).toEqual(
      (wrongPassword as AppException).getPayload(),
    );
    expect(usersService.findByNormalizedEmail).toHaveBeenCalled();
    expect(hashingService.verifyCredential).not.toHaveBeenCalled();
    expect(hashingService.verify).toHaveBeenCalledWith(
      'correct password',
      'rehash-dummy',
      2,
    );
    expect(loginAttempts.reset).not.toHaveBeenCalled();
  });

  it('records failures and locks when the threshold is reached', async () => {
    hashingService.verifyCredential.mockResolvedValue({
      valid: false,
      needsRehash: false,
    });
    loginAttempts.recordFailure.mockResolvedValue({
      locked: true,
      lockRemainingMs: 60_000,
      failures: 5,
    });

    await expect(login()).rejects.toBeInstanceOf(AppException);
    expect(loginAttempts.recordFailure).toHaveBeenCalledWith('user@example.com');
    expect(authAudit.emitPostTx).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'login_locked',
        metadata: expect.objectContaining({
          lockRemainingMs: 60_000,
          attemptCount: 5,
        }),
      }),
    );
  });

  it('rehashes an outdated credential after a successful login', async () => {
    hashingService.verifyCredential.mockResolvedValue({
      valid: true,
      needsRehash: true,
    });

    await login();

    expect(hashingService.hash).toHaveBeenCalledWith('correct password');
    expect(credentialRepo.updatePasswordHash).toHaveBeenCalledWith(
      'user-id',
      'stored-hash',
      'rehash-dummy',
      2,
    );
  });

  it('returns 503 without a cookie and revokes the session when Redis fails', async () => {
    authState.setActiveJtiUnlessRevoked.mockRejectedValue(
      new RedisUnavailableError('write', new Error('redis down')),
    );

    await expect(login()).rejects.toMatchObject({ status: 503 });
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'session-id',
      'suspicious_activity',
    );
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
    expect(loginAttempts.reset).not.toHaveBeenCalled();
    expect(authAudit.recordInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'login_success',
        sessionId: 'session-id',
      }),
      expect.anything(),
    );
    expect(authAudit.emitPostTx).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'login_failed',
        failureReason: 'activation_failed',
        metadata: { compensatedSessionId: 'session-id' },
      }),
    );
  });

  it('compensates a session when active-JTI activation is refused', async () => {
    authState.setActiveJtiUnlessRevoked.mockResolvedValue(false);

    await expect(login()).rejects.toMatchObject({
      status: 401,
      code: ErrorCode.AUTH_SESSION_ACTIVATION_FAILED,
    });
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'session-id',
      'suspicious_activity',
    );
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
  });

  it('preserves a cookie-write error when session compensation also fails', async () => {
    const cookieError = new Error('cookie write failed');
    cookieService.setRefreshToken.mockImplementation(() => {
      throw cookieError;
    });
    sessionsService.revokeSession.mockRejectedValue(
      new Error('session compensation failed'),
    );

    const error = await login().catch((caught: unknown) => caught);

    expect(error).toBe(cookieError);
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'session-id',
      'suspicious_activity',
    );
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to revoke session after auth session finalization failure',
      expect.any(String),
      { sessionId: 'session-id' },
    );
  });

  it('compensates the new session when resetting login attempts fails in Redis', async () => {
    loginAttempts.reset.mockRejectedValue(
      new RedisUnavailableError('script', new Error('redis down')),
    );

    await expect(login()).rejects.toMatchObject({ status: 503 });
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'session-id',
      'suspicious_activity',
    );
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
  });

  it('audits success and failure without raw password or raw email in metadata', async () => {
    await login();

    const [auditParams] = authAudit.recordInTransaction.mock.calls[0];
    expect(auditParams).toMatchObject({
      eventType: 'login_success',
      userId: 'user-id',
      sessionId: 'session-id',
      ipAddress: '203.0.113.9',
    });
    expect(JSON.stringify(authAudit.recordInTransaction.mock.calls)).not.toContain(
      'correct password',
    );
    expect(JSON.stringify(authAudit.recordInTransaction.mock.calls)).not.toContain(
      'user@example.com',
    );
  });
});