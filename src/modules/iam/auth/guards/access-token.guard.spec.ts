import { AppException } from '@common/exceptions/app.exception.js';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthStateRedisError } from '@infrastructure/redis/services/auth-state.service.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { AccessTokenGuard } from './access-token.guard.js';

describe('AccessTokenGuard', () => {
  const payload = {
    sub: 'user-id',
    sid: 'session-id',
    jti: 'current-jti',
    exp: Math.floor(Date.now() / 1000) + 600,
    iat: Math.floor(Date.now() / 1000),
    iss: 'issuer',
    aud: 'audience',
    role: SystemRoleEnum.ADMIN,
  };
  let request: { headers: { authorization?: string }; user?: unknown };
  let reflector: { getAllAndOverride: ReturnType<typeof vi.fn> };
  let jwt: { verifyAccessToken: ReturnType<typeof vi.fn> };
  let state: { getSnapshot: ReturnType<typeof vi.fn> };
  let guard: AccessTokenGuard;
  let context: ExecutionContext;

  beforeEach(() => {
    request = { headers: { authorization: 'Bearer signed-token' } };
    reflector = { getAllAndOverride: vi.fn().mockReturnValue(false) };
    jwt = { verifyAccessToken: vi.fn().mockResolvedValue(payload) };
    state = {
      getSnapshot: vi.fn().mockResolvedValue({
        activeJti: 'current-jti',
        revoked: false,
      }),
    };
    guard = new AccessTokenGuard(
      reflector as unknown as Reflector,
      jwt as never,
      state as never,
    );
    context = {
      getHandler: vi.fn(),
      getClass: vi.fn(),
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  });

  it('attaches the authenticated user, session, and validated role', async () => {
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual({
      userId: 'user-id',
      sessionId: 'session-id',
      role: SystemRoleEnum.ADMIN,
    });
  });

  it('preserves role-less legacy tokens as authenticated users without a role', async () => {
    const { role: _role, ...legacyPayload } = payload;
    jwt.verifyAccessToken.mockResolvedValue(legacyPayload);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual({
      userId: 'user-id',
      sessionId: 'session-id',
      role: undefined,
    });
  });

  it('rejects when auth state is missing or has a different jti', async () => {
    state.getSnapshot
      .mockResolvedValueOnce({ activeJti: null, revoked: false })
      .mockResolvedValueOnce({ activeJti: 'other-jti', revoked: false });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(guard.canActivate(context)).rejects.toMatchObject({
        code: 'AUTH_TOKEN_INVALID',
      });
    }
  });

  it('rejects a matching jti when the session revocation fence exists', async () => {
    state.getSnapshot.mockResolvedValue({
      activeJti: 'current-jti',
      revoked: true,
    });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: 'AUTH_TOKEN_INVALID',
    });
  });

  it('maps Redis failure to service unavailable rather than unauthorized', async () => {
    state.getSnapshot.mockRejectedValue(
      new AuthStateRedisError('read', new Error('timeout')),
    );

    const error = await guard
      .canActivate(context)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).getStatus()).toBe(503);
  });

  it('does not access authentication state for public routes', async () => {
    reflector.getAllAndOverride.mockReturnValue(true);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(jwt.verifyAccessToken).not.toHaveBeenCalled();
    expect(state.getSnapshot).not.toHaveBeenCalled();
  });
});
