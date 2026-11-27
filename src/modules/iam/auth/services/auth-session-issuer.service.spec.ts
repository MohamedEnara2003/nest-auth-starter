import type { FastifyReply } from 'fastify';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { DeviceTypeEnum } from '@common/enums/device.enum.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { RedisUnavailableError } from '@infrastructure/redis/redis.errors.js';
import { AuthSessionIssuer } from './auth-session-issuer.service.js';

describe('AuthSessionIssuer', () => {
  const deviceInfo: IDeviceInfo = {
    deviceId: 'device-123',
    ipAddress: '203.0.113.1',
    userAgent: 'test-browser',
    browser: 'Test',
    operatingSystem: 'Test',
    deviceType: DeviceTypeEnum.DESKTOP,
  };
  let issuer: AuthSessionIssuer;
  let sessionsService: {
    createSession: ReturnType<typeof vi.fn>;
    revokeSession: ReturnType<typeof vi.fn>;
  };
  let pepperService: { hash: ReturnType<typeof vi.fn> };
  let authState: { setActiveJtiUnlessRevoked: ReturnType<typeof vi.fn> };
  let cookieService: { setRefreshToken: ReturnType<typeof vi.fn> };
  let logger: { error: ReturnType<typeof vi.fn> };
  let order: string[];
  let reply: FastifyReply;

  beforeEach(() => {
    order = [];
    sessionsService = {
      createSession: vi.fn().mockResolvedValue({
        id: 'session-id',
        expiresAt: new Date(Date.now() + 60_000),
      }),
      revokeSession: vi.fn().mockImplementation(async () => {
        order.push('compensate');
      }),
    };
    pepperService = {
      hash: vi.fn((_purpose: HashPurpose, value: string) => ({
        hash: Buffer.from(`hashed:${value}`),
        version: 2,
      })),
    };
    authState = {
      setActiveJtiUnlessRevoked: vi.fn().mockImplementation(async () => {
        order.push('activate');
        return true;
      }),
    };
    cookieService = {
      setRefreshToken: vi.fn().mockImplementation(() => {
        order.push('cookie');
      }),
    };
    logger = { error: vi.fn() };
    reply = {} as FastifyReply;
    issuer = new AuthSessionIssuer(
      sessionsService as never,
      {
        issueAccessToken: vi.fn().mockImplementation(async () => {
          order.push('issue-token');
          return {
            token: 'access-token',
            jti: 'jti',
            expiresAt: new Date(Date.now() + 600_000),
          };
        }),
      } as never,
      {
        getOrThrow: vi.fn(
          (key: string) =>
            ({
              JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
              SESSION_ABSOLUTE_TTL: '30d',
            })[key],
        ),
      } as never,
      pepperService as never,
      authState as never,
      cookieService as never,
      logger as never,
    );
  });

  it('creates a session with a peppered refresh hash and returns the raw token only for the cookie', async () => {
    const result = await issuer.createSessionWithin(
      {} as never,
      { id: 'user-id', role: 'user' as never },
      deviceInfo,
    );

    expect(pepperService.hash).toHaveBeenCalledWith(
      HashPurpose.REFRESH_TOKEN,
      expect.any(String),
    );
    expect(sessionsService.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-id',
        refreshTokenHash: expect.any(Buffer),
        refreshTokenLocator: expect.any(String),
        pepperVersion: 2,
        deviceInfo,
      }),
      {},
    );
    expect(result.refreshToken).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(result.accessToken.token).toBe('access-token');
  });

  it('finalizes in JTI, caller hook, cookie order', async () => {
    const result = {
      sessionId: 'session-id',
      sessionExpiresAt: new Date(Date.now() + 60_000),
      refreshToken: 'locator.secret',
      accessToken: {
        token: 'access-token',
        jti: 'jti',
        expiresAt: new Date(Date.now() + 600_000),
      },
    };

    const response = await issuer.finalize(result, reply, {
      afterActivation: async () => {
        order.push('after-activation');
      },
    });

    expect(order).toEqual(['activate', 'after-activation', 'cookie']);
    expect(cookieService.setRefreshToken).toHaveBeenCalledWith(
      reply,
      'locator.secret',
      result.sessionExpiresAt,
    );
    expect(response).toMatchObject({ accessToken: 'access-token' });
  });

  it('compensates a refused activation and returns the uniform activation 401', async () => {
    authState.setActiveJtiUnlessRevoked.mockResolvedValue(false);

    await expect(
      issuer.finalize(
        {
          sessionId: 'session-id',
          sessionExpiresAt: new Date(),
          refreshToken: 'locator.secret',
          accessToken: {
            token: 'access-token',
            jti: 'jti',
            expiresAt: new Date(Date.now() + 600_000),
          },
        },
        reply,
      ),
    ).rejects.toMatchObject({
      status: 401,
      code: ErrorCode.AUTH_SESSION_ACTIVATION_FAILED,
    });
    expect(sessionsService.revokeSession).toHaveBeenCalledOnce();
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
  });

  it('maps Redis unavailability to 503 and compensates the committed session', async () => {
    authState.setActiveJtiUnlessRevoked.mockRejectedValue(
      new RedisUnavailableError('write', new Error('down')),
    );

    await expect(
      issuer.finalize(
        {
          sessionId: 'session-id',
          sessionExpiresAt: new Date(),
          refreshToken: 'locator.secret',
          accessToken: {
            token: 'access-token',
            jti: 'jti',
            expiresAt: new Date(Date.now() + 600_000),
          },
        },
        reply,
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(sessionsService.revokeSession).toHaveBeenCalledOnce();
    expect(cookieService.setRefreshToken).not.toHaveBeenCalled();
  });

  it('preserves unexpected and cookie errors even if compensation fails', async () => {
    const cookieError = new Error('cookie write failed');
    cookieService.setRefreshToken.mockImplementation(() => {
      throw cookieError;
    });
    sessionsService.revokeSession.mockRejectedValue(
      new Error('compensation failed'),
    );

    const error = await issuer
      .finalize(
        {
          sessionId: 'session-id',
          sessionExpiresAt: new Date(),
          refreshToken: 'locator.secret',
          accessToken: {
            token: 'access-token',
            jti: 'jti',
            expiresAt: new Date(Date.now() + 600_000),
          },
        },
        reply,
      )
      .catch((caught: unknown) => caught);

    expect(error).toBe(cookieError);
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to revoke session after auth session finalization failure',
      expect.any(String),
      { sessionId: 'session-id' },
    );
  });
});
