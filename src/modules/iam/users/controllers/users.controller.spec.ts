import type { FastifyReply } from 'fastify';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import { UsersController } from './users.controller.js';
import { UsersService } from '../users.service.js';
import { UserSecurityService } from '../services/user-security.service.js';

describe('UsersController', () => {
  let controller: UsersController;
  let usersService: {
    getProfile: ReturnType<typeof vi.fn>;
    updateProfile: ReturnType<typeof vi.fn>;
    deleteAccount: ReturnType<typeof vi.fn>;
  };
  let userSecurity: {
    requestEmailChange: ReturnType<typeof vi.fn>;
    resendEmailChange: ReturnType<typeof vi.fn>;
    confirmEmailChange: ReturnType<typeof vi.fn>;
    requestTotpEnrollment: ReturnType<typeof vi.fn>;
    confirmTotpEnrollment: ReturnType<typeof vi.fn>;
    disableTotp: ReturnType<typeof vi.fn>;
    getRecoveryCodesStatus: ReturnType<typeof vi.fn>;
    regenerateRecoveryCodes: ReturnType<typeof vi.fn>;
    listLinkedAccounts: ReturnType<typeof vi.fn>;
    startOAuthLink: ReturnType<typeof vi.fn>;
    unlinkOAuthAccount: ReturnType<typeof vi.fn>;
  };
  let cookieService: {
    clearRefreshToken: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    usersService = {
      getProfile: vi.fn(),
      updateProfile: vi.fn(),
      deleteAccount: vi.fn(),
    };
    userSecurity = {
      requestEmailChange: vi.fn(),
      resendEmailChange: vi.fn(),
      confirmEmailChange: vi.fn(),
      requestTotpEnrollment: vi.fn(),
      confirmTotpEnrollment: vi.fn(),
      disableTotp: vi.fn(),
      getRecoveryCodesStatus: vi.fn(),
      regenerateRecoveryCodes: vi.fn(),
      listLinkedAccounts: vi.fn(),
      startOAuthLink: vi.fn(),
      unlinkOAuthAccount: vi.fn(),
    };
    cookieService = {
      clearRefreshToken: vi.fn(),
    };
    controller = new UsersController(
      usersService as unknown as UsersService,
      userSecurity as unknown as UserSecurityService,
      cookieService as unknown as CookieService,
    );
  });

  it('delegates profile read, update, and account deletion with cookie clearing', async () => {
    const user = { userId: 'user-1', sessionId: 'session-1' };
    const reply = {} as FastifyReply;
    usersService.getProfile.mockResolvedValue({ id: 'user-1' });
    usersService.updateProfile.mockResolvedValue({
      id: 'user-1',
      displayName: 'Jane Updated',
    });

    await expect(controller.getProfile(user)).resolves.toEqual({ id: 'user-1' });
    await expect(
      controller.updateProfile(user, { displayName: 'Jane Updated' }),
    ).resolves.toEqual({ id: 'user-1', displayName: 'Jane Updated' });

    await controller.deleteAccount(
      user,
      { password: 'Valid-Password-1!' },
      reply,
    );
    expect(usersService.deleteAccount).toHaveBeenCalledWith('user-1', {
      password: 'Valid-Password-1!',
    });
    expect(cookieService.clearRefreshToken).toHaveBeenCalledWith(reply);
  });

  it('delegates email-change and 2FA settings routes to UserSecurityService', async () => {
    const user = { userId: 'user-1', sessionId: 'session-1' };
    await controller.requestEmailChange(user, {
      email: 'next@example.test',
      password: 'Valid-Password-1!',
    });
    await controller.resendEmailChange(user);
    await controller.confirmEmailChange(user, { code: '123456' });

    expect(userSecurity.requestEmailChange).toHaveBeenCalledWith('user-1', {
      email: 'next@example.test',
      password: 'Valid-Password-1!',
    });
    expect(userSecurity.resendEmailChange).toHaveBeenCalledWith('user-1');
    expect(userSecurity.confirmEmailChange).toHaveBeenCalledWith(user, '123456');

    await controller.requestTotpEnrollment(user, {
      password: 'Valid-Password-1!',
    });
    await controller.confirmTotpEnrollment(user, { code: '123456' });
    await controller.disableTotp(user, {
      password: 'Valid-Password-1!',
      code: '123456',
    });
    await controller.getRecoveryCodesStatus(user);
    await controller.regenerateRecoveryCodes(user, {
      password: 'Valid-Password-1!',
      code: '654321',
    });

    expect(userSecurity.requestTotpEnrollment).toHaveBeenCalledWith(
      'user-1',
      'Valid-Password-1!',
    );
    expect(userSecurity.confirmTotpEnrollment).toHaveBeenCalledWith(
      'user-1',
      '123456',
    );
    expect(userSecurity.disableTotp).toHaveBeenCalledWith(user, {
      password: 'Valid-Password-1!',
      code: '123456',
    });
    expect(userSecurity.getRecoveryCodesStatus).toHaveBeenCalledWith('user-1');
    expect(userSecurity.regenerateRecoveryCodes).toHaveBeenCalledWith(
      'user-1',
      {
        password: 'Valid-Password-1!',
        code: '654321',
      },
    );

    const reply = {} as FastifyReply;
    await controller.getLinkedAccounts(user);
    await controller.startOAuthLink(
      user,
      { provider: OAuthProvider.GOOGLE },
      { password: 'Valid-Password-1!' },
      reply,
    );
    await controller.unlinkAccount(
      user,
      { provider: OAuthProvider.GOOGLE },
      { password: 'Valid-Password-1!', code: '123456' },
    );

    expect(userSecurity.listLinkedAccounts).toHaveBeenCalledWith('user-1');
    expect(userSecurity.startOAuthLink).toHaveBeenCalledWith(
      'user-1',
      OAuthProvider.GOOGLE,
      { password: 'Valid-Password-1!' },
      reply,
    );
    expect(userSecurity.unlinkOAuthAccount).toHaveBeenCalledWith(
      user,
      OAuthProvider.GOOGLE,
      { password: 'Valid-Password-1!', code: '123456' },
    );
  });
});
