import type { FastifyReply } from 'fastify';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import { SessionsController } from './sessions.controller.js';
import { SessionRevokeReason } from './enums/session-revoke-reason.enum.js';
import { SessionsService } from './sessions.service.js';

describe('SessionsController', () => {
  let controller: SessionsController;
  let sessionsService: {
    listActiveForUser: ReturnType<typeof vi.fn>;
    revokeAllForUser: ReturnType<typeof vi.fn>;
    revokeSessionForUser: ReturnType<typeof vi.fn>;
  };
  let cookieService: {
    clearRefreshToken: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    sessionsService = {
      listActiveForUser: vi.fn(),
      revokeAllForUser: vi.fn(),
      revokeSessionForUser: vi.fn(),
    };
    cookieService = {
      clearRefreshToken: vi.fn(),
    };
    controller = new SessionsController(
      sessionsService as unknown as SessionsService,
      cookieService as unknown as CookieService,
    );
  });

  it('lists active sessions scoped to the authenticated user', async () => {
    const projected = [{ id: 'session-1', isCurrent: true }];
    sessionsService.listActiveForUser.mockResolvedValue(projected);

    await expect(
      controller.listSessions({
        userId: 'user-1',
        sessionId: 'session-1',
      }),
    ).resolves.toEqual(projected);
    expect(sessionsService.listActiveForUser).toHaveBeenCalledWith(
      'user-1',
      'session-1',
    );
  });

  it('clears the refresh cookie only when revoking the current owned session', async () => {
    const reply = {} as FastifyReply;
    sessionsService.revokeSessionForUser.mockResolvedValue(true);

    await controller.revokeSession(
      'session-current',
      { userId: 'user-1', sessionId: 'session-current' },
      reply,
    );

    expect(sessionsService.revokeSessionForUser).toHaveBeenCalledWith(
      'session-current',
      'user-1',
      SessionRevokeReason.LOGOUT,
    );
    expect(cookieService.clearRefreshToken).toHaveBeenCalledWith(reply);
  });

  it('does not clear the refresh cookie when revoking another session or missing session', async () => {
    const reply = {} as FastifyReply;
    sessionsService.revokeSessionForUser.mockResolvedValueOnce(true);

    await controller.revokeSession(
      'session-other',
      { userId: 'user-1', sessionId: 'session-current' },
      reply,
    );
    expect(cookieService.clearRefreshToken).not.toHaveBeenCalled();

    sessionsService.revokeSessionForUser.mockResolvedValueOnce(false);
    await controller.revokeSession(
      'session-current',
      { userId: 'user-1', sessionId: 'session-current' },
      reply,
    );
    expect(cookieService.clearRefreshToken).not.toHaveBeenCalled();
  });
});
