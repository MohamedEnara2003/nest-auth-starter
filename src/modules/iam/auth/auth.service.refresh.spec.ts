import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { JWT_ACCESS_TTL_SECONDS } from '@infrastructure/jwt/jwt.constants.js';
import { RefreshService } from './services/refresh.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { AuthSessionIssuer } from './services/auth-session-issuer.service.js';

describe('AuthService refresh rotation', () => {
  const locator = 'L'.repeat(22);
  const currentSecret = 'C'.repeat(43);
  const previousSecret = 'P'.repeat(43);
  const currentHash = Buffer.alloc(32, 1);
  const previousHash = Buffer.alloc(32, 2);
  const nextHash = Buffer.alloc(32, 3);
  let service: RefreshService;
  let session: Record<string, unknown>;
  let sessionsService: Record<string, ReturnType<typeof vi.fn>>;
  let pepperService: Record<string, ReturnType<typeof vi.fn>>;
  let authState: Record<string, ReturnType<typeof vi.fn>>;
  let cookieService: Record<string, ReturnType<typeof vi.fn>>;
  let logger: Record<string, ReturnType<typeof vi.fn>>;
  let authAudit: {
    recordInTransaction: ReturnType<typeof vi.fn>;
    recordBestEffort: ReturnType<typeof vi.fn>;
  };
  let jwt: { issueAccessToken: ReturnType<typeof vi.fn> };
  let config: {
    getOrThrow: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
  };

  const makeReply = () => ({ request: { cookies: {} } }) as never;

  beforeEach(() => {
    session = {
      id: 'session-id',
      userId: 'user-id',
      refreshTokenLocator: locator,
      refreshTokenHash: currentHash,
      pepperVersion: 1,
      previousRefreshTokenHash: null,
      previousPepperVersion: null,
      rotatedAt: null,
      expiresAt: new Date(Date.now() + 7 * 86400_000),
      absoluteExpiresAt: new Date(Date.now() + 30 * 86400_000),
      lastUsedAt: null,
      revokedAt: null,
    };
    sessionsService = {
      findByRefreshLocator: vi.fn().mockResolvedValue(session),
      rotateRefreshToken: vi.fn().mockResolvedValue(true),
      restoreRefreshToken: vi.fn().mockResolvedValue(true),
      revokeSession: vi.fn().mockResolvedValue(undefined),
      revokeSessionInTransaction: vi.fn().mockResolvedValue(undefined),
      writeRevocationState: vi.fn().mockResolvedValue(undefined),
    };
    pepperService = {
      hash: vi.fn((_purpose: HashPurpose, value: string) => ({
        hash: value === currentSecret ? currentHash : nextHash,
        version: 2,
      })),
      verify: vi.fn(
        (_purpose: HashPurpose, value: string, expected: Buffer) =>
          (expected.equals(currentHash) && value === currentSecret) ||
          (expected.equals(previousHash) && value === previousSecret),
      ),
    };
    authState = {
      setActiveJtiUnlessRevoked: vi.fn().mockResolvedValue(true),
      deleteActive: vi.fn().mockResolvedValue(undefined),
    };
    cookieService = {
      get: vi.fn().mockReturnValue(`${locator}.${currentSecret}`),
      setRefreshToken: vi.fn(),
      clearRefreshToken: vi.fn(),
      set: vi.fn(),
      clear: vi.fn(),
    };
    logger = {
      error: vi.fn(),
      securityEvent: vi.fn(),
    };
    jwt = {
      issueAccessToken: vi.fn().mockResolvedValue({
        token: 'access-token',
        jti: 'new-jti',
        expiresAt: new Date(Date.now() + 600_000),
      }),
    };
    config = {
      getOrThrow: vi.fn(
        (key: string) =>
          ({
            COOKIE_NAME: 'refresh_cookie',
            REUSE_GRACE_SECONDS: 20,
            JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
            SESSION_ABSOLUTE_TTL: '30d',
          })[key],
      ),
      get: vi.fn(),
    };
    const authSessionIssuer = new AuthSessionIssuer(
      sessionsService as never,
      jwt as never,
      config as never,
      pepperService as never,
      authState as never,
      cookieService as never,
      logger as never,
    );
    const usersService = {
      findUserById: vi.fn().mockResolvedValue({ status: 'active' }),
    };
    const transactionService = {
      runInTransaction: vi.fn(
        async (work: (manager: unknown) => Promise<unknown>) => work({}),
      ),
    };

    authAudit = {
      recordInTransaction: vi.fn().mockResolvedValue(undefined),
      recordBestEffort: vi.fn().mockResolvedValue(undefined),
    };

    service = new RefreshService(
      cookieService as never,
      sessionsService as never,
      usersService as never,
      pepperService as never,
      jwt as never,
      transactionService as never,
      config as never,
      authState as never,
      authSessionIssuer,
      logger as never,
      authAudit as never,
    );
  });

  it('rotates a current token with a CAS and replaces Redis state', async () => {
    const reply = makeReply();

    await expect(service.refresh(reply)).resolves.toMatchObject({
      accessToken: 'access-token',
      expiresInSeconds: JWT_ACCESS_TTL_SECONDS,
    });

    expect(sessionsService.rotateRefreshToken).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-id',
        currentHash,
        currentPepperVersion: 1,
        nextHash,
        nextPepperVersion: 2,
      }),
      expect.any(Object),
    );
    expect(authState.setActiveJtiUnlessRevoked).toHaveBeenCalledWith(
      'session-id',
      'new-jti',
      expect.any(Number),
    );
    expect(cookieService.setRefreshToken).toHaveBeenCalledWith(
      reply,
      expect.stringMatching(new RegExp(`^${locator}\\.[A-Za-z0-9_-]{43}$`)),
      expect.any(Date),
    );
  });

  it('rejects a previous token inside the grace window without rotating or revoking', async () => {
    session.previousRefreshTokenHash = previousHash;
    session.previousPepperVersion = 1;
    session.rotatedAt = new Date();
    cookieService.get.mockReturnValue(`${locator}.${previousSecret}`);

    await expect(service.refresh(makeReply())).rejects.toMatchObject({
      code: ErrorCode.AUTH_REFRESH_RACE,
    });
    expect(sessionsService.rotateRefreshToken).not.toHaveBeenCalled();
    expect(sessionsService.revokeSession).not.toHaveBeenCalled();
  });

  it('revokes and logs a previous token presented outside the grace window', async () => {
    session.previousRefreshTokenHash = previousHash;
    session.previousPepperVersion = 1;
    session.rotatedAt = new Date(Date.now() - 30_000);
    cookieService.get.mockReturnValue(`${locator}.${previousSecret}`);

    await expect(service.refresh(makeReply())).rejects.toMatchObject({
      code: ErrorCode.AUTH_REFRESH_REUSED,
    });
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'session-id',
      SessionRevokeReason.REUSE_DETECTED,
      'user-id',
    );
    expect(authAudit.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'refresh_token_reused',
        userId: 'user-id',
        sessionId: 'session-id',
        failureReason: 'reuse_detected',
      }),
    );
  });

  it('does not revoke a session for an unknown refresh hash', async () => {
    cookieService.get.mockReturnValue(`${locator}.${'X'.repeat(43)}`);

    await expect(service.refresh(makeReply())).rejects.toMatchObject({
      code: ErrorCode.AUTH_REFRESH_INVALID,
    });
    expect(sessionsService.revokeSession).not.toHaveBeenCalled();
  });

  it('restores the prior database hash after Redis failure so the old cookie can retry', async () => {
    authState.setActiveJtiUnlessRevoked.mockRejectedValue(
      new Error('Redis unavailable'),
    );

    const error = await service
      .refresh(makeReply())
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).getStatus()).toBe(503);
    expect(sessionsService.restoreRefreshToken).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-id',
        currentHash: nextHash,
        refreshTokenHash: currentHash,
        pepperVersion: 1,
      }),
    );
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
  });

  it('rejects and revokes when the revocation fence blocks activation', async () => {
    authState.setActiveJtiUnlessRevoked.mockResolvedValue(false);

    await expect(service.refresh(makeReply())).rejects.toMatchObject({
      code: ErrorCode.AUTH_REFRESH_INVALID,
    });
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'session-id',
      SessionRevokeReason.LOGOUT,
      'user-id',
    );
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
  });
});
