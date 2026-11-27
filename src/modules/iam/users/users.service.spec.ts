import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { CredentialVerificationService } from '@modules/iam/credentials/services/credential-verification.service.js';
import { OAuthAccountService } from '@modules/iam/oauth/services/oauth-account.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { UserStatus } from './enums/user-status.enum.js';
import { UserRepository } from './repositories/user.repository.js';
import { UsersService } from './users.service.js';

describe('UsersService', () => {
  let service: UsersService;
  let userRepo: {
    findOne: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
  };
  let sessionsService: {
    lockUserSessions: ReturnType<typeof vi.fn>;
    revokeUserSessionsInTransaction: ReturnType<typeof vi.fn>;
    writeRevocationState: ReturnType<typeof vi.fn>;
    revokeAllForUser: ReturnType<typeof vi.fn>;
  };
  let credentialVerification: {
    verifyPassword: ReturnType<typeof vi.fn>;
  };
  let userCredentialRepo: {
    existsForUser: ReturnType<typeof vi.fn>;
  };
  let transactions: {
    runInTransaction: ReturnType<typeof vi.fn>;
  };
  let logger: {
    securityEvent: ReturnType<typeof vi.fn>;
  };
  let totpService: {
    verifyUserTotp: ReturnType<typeof vi.fn>;
    consumeRecoveryCode: ReturnType<typeof vi.fn>;
    removeAllForUser: ReturnType<typeof vi.fn>;
    clearPendingState: ReturnType<typeof vi.fn>;
  };
  let oauthAccountService: {
    removeAllForUser: ReturnType<typeof vi.fn>;
  };

  const activeUser = {
    id: 'user-1',
    email: 'jane@example.test',
    displayName: 'Jane Doe',
    locale: SupportedLanguage.EN,
    role: SystemRoleEnum.USER,
    status: UserStatus.ACTIVE,
    twoFactorEnabled: false,
    createdAt: new Date('2026-11-22T08:00:00.000Z'),
    signupIp: '198.51.100.1',
    deletedAt: null,
  };

  beforeEach(() => {
    userRepo = {
      findOne: vi.fn().mockResolvedValue(activeUser),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
      save: vi.fn(),
    };
    sessionsService = {
      lockUserSessions: vi.fn().mockResolvedValue(undefined),
      revokeUserSessionsInTransaction: vi
        .fn()
        .mockResolvedValue(['session-1', 'session-2']),
      writeRevocationState: vi.fn().mockResolvedValue(undefined),
      revokeAllForUser: vi.fn().mockResolvedValue(undefined),
    };
    credentialVerification = {
      verifyPassword: vi.fn().mockResolvedValue({ id: 'cred-1' }),
    };
    userCredentialRepo = {
      existsForUser: vi.fn().mockResolvedValue(true),
    };
    transactions = {
      runInTransaction: vi.fn(async (work: (em: unknown) => Promise<unknown>) =>
        work('tx-manager'),
      ),
    };
    logger = {
      securityEvent: vi.fn(),
    };
    totpService = {
      verifyUserTotp: vi.fn().mockResolvedValue(undefined),
      consumeRecoveryCode: vi.fn().mockResolvedValue(9),
      removeAllForUser: vi.fn().mockResolvedValue(undefined),
      clearPendingState: vi.fn().mockResolvedValue(undefined),
    };
    oauthAccountService = {
      removeAllForUser: vi.fn().mockResolvedValue(undefined),
    };

    service = new UsersService(
      userRepo as unknown as UserRepository,
      sessionsService as unknown as SessionsService,
      credentialVerification as unknown as CredentialVerificationService,
      userCredentialRepo as unknown as UserCredentialRepository,
      transactions as unknown as TransactionService,
      logger as unknown as AppLogger,
      totpService as unknown as TotpService,
      oauthAccountService as unknown as OAuthAccountService,
      {
        recordInTransaction: vi.fn().mockResolvedValue(undefined),
        emitPostTx: vi.fn(),
      } as never,
    );
  });

  it('projects only approved public fields on getProfile', async () => {
    const profile = await service.getProfile('user-1');

    expect(profile).toEqual({
      id: 'user-1',
      email: 'jane@example.test',
      displayName: 'Jane Doe',
      locale: SupportedLanguage.EN,
      role: SystemRoleEnum.USER,
      status: UserStatus.ACTIVE,
      twoFactorEnabled: false,
      hasPassword: true,
      createdAt: activeUser.createdAt,
    });
    expect(profile).not.toHaveProperty('signupIp');
    expect(profile).not.toHaveProperty('deletedAt');

    userCredentialRepo.existsForUser.mockResolvedValueOnce(false);
    const passwordlessProfile = await service.getProfile('user-1');
    expect(passwordlessProfile.hasPassword).toBe(false);
  });

  it('rejects deleted users on getProfile with notFound', async () => {
    userRepo.findOne.mockResolvedValue({
      ...activeUser,
      status: UserStatus.DELETED,
    });

    await expect(service.getProfile('user-1')).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_NOT_FOUND,
    });
  });

  it('updates only displayName and locale and skips DB write for empty PATCH', async () => {
    const unchanged = await service.updateProfile('user-1', {});
    expect(userRepo.update).not.toHaveBeenCalled();
    expect(unchanged.displayName).toBe('Jane Doe');

    userRepo.findOne
      .mockResolvedValueOnce(activeUser)
      .mockResolvedValueOnce({
        ...activeUser,
        displayName: 'Jane Updated',
        locale: SupportedLanguage.AR,
      });

    const updated = await service.updateProfile('user-1', {
      displayName: 'Jane Updated',
      locale: SupportedLanguage.AR,
    });
    expect(userRepo.update).toHaveBeenCalledWith(
      { id: 'user-1', status: UserStatus.ACTIVE },
      { displayName: 'Jane Updated', locale: SupportedLanguage.AR },
    );
    expect(updated.displayName).toBe('Jane Updated');
    expect(updated.locale).toBe(SupportedLanguage.AR);
  });

  it('rejects account deletion when reauthentication fails without mutating state', async () => {
    credentialVerification.verifyPassword.mockResolvedValue(null);

    await expect(
      service.deleteAccount('user-1', { password: 'Wrong-Password-1!' }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_INVALID_CREDENTIALS,
    });
    expect(transactions.runInTransaction).not.toHaveBeenCalled();
    expect(sessionsService.writeRevocationState).not.toHaveBeenCalled();
  });

  it('requires valid TOTP or recovery code on deleteAccount when twoFactorEnabled is true', async () => {
    const totpUser = { ...activeUser, twoFactorEnabled: true };
    userRepo.findOne.mockResolvedValue(totpUser);

    await expect(
      service.deleteAccount('user-1', { password: 'Valid-Password-1!' }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });
    expect(transactions.runInTransaction).not.toHaveBeenCalled();

    await expect(
      service.deleteAccount('user-1', {
        password: 'Valid-Password-1!',
        code: '123456',
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });
    expect(transactions.runInTransaction).not.toHaveBeenCalled();

    const { AppException } = await import('@common/exceptions/app.exception.js');
    totpService.verifyUserTotp.mockRejectedValueOnce(
      AppException.badRequest(ErrorCode.OTP_INVALID, 'error.otp.invalid'),
    );
    await expect(
      service.deleteAccount('user-1', {
        password: 'Valid-Password-1!',
        code: '000000',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID, status: 400 });
    expect(totpService.removeAllForUser).not.toHaveBeenCalled();
    expect(sessionsService.writeRevocationState).not.toHaveBeenCalled();

    totpService.verifyUserTotp.mockRejectedValueOnce(
      AppException.tooManyRequests(ErrorCode.RATE_LIMITED, 'error.otp.locked', 60_000),
    );
    await expect(
      service.deleteAccount('user-1', {
        password: 'Valid-Password-1!',
        code: '123456',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, status: 429 });
    expect(totpService.removeAllForUser).not.toHaveBeenCalled();

    await service.deleteAccount('user-1', {
      password: 'Valid-Password-1!',
      code: '123456',
    });
    expect(totpService.verifyUserTotp).toHaveBeenCalledWith(
      'user-1',
      '123456',
      'tx-manager',
    );
    expect(totpService.removeAllForUser).toHaveBeenCalledWith(
      'user-1',
      'tx-manager',
    );

    await service.deleteAccount('user-1', {
      password: 'Valid-Password-1!',
      recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
    });
    expect(totpService.consumeRecoveryCode).toHaveBeenCalledWith(
      'user-1',
      'AAAA-BBBB-CCCC-DDDD',
      'tx-manager',
    );
  });

  it('soft-deletes user and revokes sessions in one transaction, then fences Redis post-commit', async () => {
    const operations: string[] = [];
    userRepo.update.mockImplementation(async () => {
      operations.push('db-user-delete');
      return { affected: 1 };
    });
    totpService.removeAllForUser.mockImplementation(async () => {
      operations.push('db-totp-delete');
    });
    sessionsService.revokeUserSessionsInTransaction.mockImplementation(
      async () => {
        operations.push('db-sessions-revoke');
        return ['s1', 's2'];
      },
    );
    sessionsService.writeRevocationState.mockImplementation(async () => {
      operations.push('redis-fence');
    });
    totpService.clearPendingState.mockImplementation(async () => {
      operations.push('redis-totp-clear');
    });

    await service.deleteAccount('user-1', { password: 'Valid-Password-1!' });

    expect(operations).toEqual([
      'db-user-delete',
      'db-totp-delete',
      'db-sessions-revoke',
      'redis-fence',
      'redis-totp-clear',
    ]);
    expect(userRepo.update).toHaveBeenCalledWith(
      { id: 'user-1', status: UserStatus.ACTIVE },
      {
        status: UserStatus.DELETED,
        deletedAt: expect.any(Date),
        twoFactorEnabled: false,
      },
      'tx-manager',
    );
    expect(totpService.removeAllForUser).toHaveBeenCalledWith(
      'user-1',
      'tx-manager',
    );
    expect(oauthAccountService.removeAllForUser).toHaveBeenCalledWith(
      'user-1',
      'tx-manager',
    );
    expect(sessionsService.revokeUserSessionsInTransaction).toHaveBeenCalledWith(
      'user-1',
      SessionRevokeReason.ACCOUNT_DELETED,
      'tx-manager',
    );
    expect(sessionsService.writeRevocationState).toHaveBeenCalledWith([
      's1',
      's2',
    ]);
    expect(totpService.clearPendingState).toHaveBeenCalledWith('user-1');
  });

  it('cleans up TOTP data and resets twoFactorEnabled inside setStatus(DELETED) transaction', async () => {
    await service.setStatus('user-1', UserStatus.DELETED);

    expect(sessionsService.lockUserSessions).toHaveBeenCalledWith(
      'user-1',
      'tx-manager',
    );
    expect(totpService.removeAllForUser).toHaveBeenCalledWith(
      'user-1',
      'tx-manager',
    );
    expect(oauthAccountService.removeAllForUser).toHaveBeenCalledWith(
      'user-1',
      'tx-manager',
    );
    expect(userRepo.update).toHaveBeenCalledWith(
      { id: 'user-1' },
      {
        status: UserStatus.DELETED,
        deletedAt: expect.any(Date),
        twoFactorEnabled: false,
      },
      'tx-manager',
    );
    expect(sessionsService.revokeUserSessionsInTransaction).toHaveBeenCalledWith(
      'user-1',
      SessionRevokeReason.ACCOUNT_DELETED,
      'tx-manager',
    );
    expect(sessionsService.writeRevocationState).toHaveBeenCalledWith([
      'session-1',
      'session-2',
    ]);
    expect(totpService.clearPendingState).toHaveBeenCalledWith('user-1');
  });
});
