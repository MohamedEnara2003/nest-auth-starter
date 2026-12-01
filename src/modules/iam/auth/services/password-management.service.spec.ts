import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import type { AppLogger } from '@common/logger/logger.service.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import type { EnvConfig } from '@config/env.schema.js';
import type { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import type { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import type { TransactionService } from '@infrastructure/database/transaction.service.js';
import type { MailProducer } from '@infrastructure/mail/mail.producer.js';
import type { PasswordResetTokenRepository } from '@modules/iam/credentials/repositories/password-reset-token.repository.js';
import type { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import type { CredentialVerificationService } from '@modules/iam/credentials/services/credential-verification.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import type { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import type { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import type { UsersService } from '@modules/iam/users/users.service.js';
import type { ConfigService } from '@nestjs/config';
import { PasswordManagementService } from './password-management.service.js';

describe('PasswordManagementService', () => {
  let service: PasswordManagementService;
  let usersService: {
    findByNormalizedEmail: ReturnType<typeof vi.fn>;
    findUserById: ReturnType<typeof vi.fn>;
  };
  let resetTokens: {
    findByLocator: ReturnType<typeof vi.fn>;
    lockByLocator: ReturnType<typeof vi.fn>;
    consumeIfActive: ReturnType<typeof vi.fn>;
  };
  let credentials: {
    createCredential: ReturnType<typeof vi.fn>;
    findByUserIdForUpdate: ReturnType<typeof vi.fn>;
    updatePasswordHash: ReturnType<typeof vi.fn>;
  };
  let pepper: {
    verify: ReturnType<typeof vi.fn>;
  };
  let credentialVerification: {
    verifyPassword: ReturnType<typeof vi.fn>;
  };
  let hashing: {
    hash: ReturnType<typeof vi.fn>;
  };
  let transactions: {
    runInTransaction: ReturnType<typeof vi.fn>;
  };
  let sessions: {
    lockUserSessions: ReturnType<typeof vi.fn>;
    revokeUserSessionsInTransaction: ReturnType<typeof vi.fn>;
    writeRevocationState: ReturnType<typeof vi.fn>;
  };
  let totpService: {
    verifyUserTotp: ReturnType<typeof vi.fn>;
    consumeRecoveryCode: ReturnType<typeof vi.fn>;
  };

  const activeUser = {
    id: 'user-1',
    email: 'jane@example.test',
    displayName: 'Jane Doe',
    locale: SupportedLanguage.EN,
    status: UserStatus.ACTIVE,
    emailVerifiedAt: new Date('2026-11-20T00:00:00.000Z'),
    twoFactorEnabled: false,
  };

  beforeEach(() => {
    usersService = {
      findByNormalizedEmail: vi.fn(),
      findUserById: vi.fn().mockResolvedValue(activeUser),
    };
    const validTokenRecord = {
      id: '11111111-1111-4111-8111-111111111111',
      userId: 'user-1',
      tokenHash: Buffer.alloc(32, 1),
      pepperVersion: 1,
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    };
    resetTokens = {
      findByLocator: vi.fn().mockResolvedValue(validTokenRecord),
      lockByLocator: vi.fn().mockResolvedValue(validTokenRecord),
      consumeIfActive: vi.fn().mockResolvedValue(true),
    };
    credentials = {
      createCredential: vi.fn().mockResolvedValue({ userId: 'user-1' }),
      findByUserIdForUpdate: vi
        .fn()
        .mockResolvedValue({ userId: 'user-1', passwordHash: 'old-hash' }),
      updatePasswordHash: vi.fn().mockResolvedValue(true),
    };
    pepper = {
      verify: vi.fn().mockReturnValue(true),
    };
    credentialVerification = {
      verifyPassword: vi.fn().mockResolvedValue({ passwordHash: 'old-hash' }),
    };
    hashing = {
      hash: vi.fn().mockResolvedValue({ hash: 'new-hash', pepperVersion: 1 }),
    };
    transactions = {
      runInTransaction: vi.fn(async (work: (em: unknown) => Promise<unknown>) =>
        work('tx-manager'),
      ),
    };
    sessions = {
      lockUserSessions: vi.fn().mockResolvedValue(undefined),
      revokeUserSessionsInTransaction: vi.fn().mockResolvedValue(['other-sid']),
      writeRevocationState: vi.fn().mockResolvedValue(undefined),
    };
    totpService = {
      verifyUserTotp: vi.fn().mockResolvedValue(undefined),
      consumeRecoveryCode: vi.fn().mockResolvedValue(9),
    };

    service = new PasswordManagementService(
      usersService as unknown as UsersService,
      resetTokens as unknown as PasswordResetTokenRepository,
      credentials as unknown as UserCredentialRepository,
      credentialVerification as unknown as CredentialVerificationService,
      hashing as unknown as HashingService,
      pepper as unknown as PepperService,
      transactions as unknown as TransactionService,
      sessions as unknown as SessionsService,
      {} as MailProducer,
      totpService as unknown as TotpService,
      { getOrThrow: vi.fn() } as unknown as ConfigService<EnvConfig, true>,
      { securityEvent: vi.fn() } as unknown as AppLogger,
      {
        recordInTransaction: vi.fn().mockResolvedValue(undefined),
        emitPostTx: vi.fn(),
      } as never,
      {
        acquireMailSlot: vi.fn().mockResolvedValue({
          cooldownKey: 'cd',
          resendKey: 'rs',
          token: 'tok',
        }),
        releaseMailSlot: vi.fn().mockResolvedValue(undefined),
      } as never,
    );
  });

  it('changes password without 2FA step-up when twoFactorEnabled is false', async () => {
    await expect(
      service.changePassword(
        { userId: 'user-1', sessionId: 'current-sid' },
        {
          currentPassword: 'Old-Password-1!',
          newPassword: 'New-Password-2!',
          confirmPassword: 'New-Password-2!',
        },
      ),
    ).resolves.toEqual({ changed: true });

    expect(totpService.verifyUserTotp).not.toHaveBeenCalled();
    expect(totpService.consumeRecoveryCode).not.toHaveBeenCalled();
    expect(credentials.updatePasswordHash).toHaveBeenCalledWith(
      'user-1',
      'old-hash',
      'new-hash',
      1,
      'tx-manager',
    );
    expect(sessions.revokeUserSessionsInTransaction).toHaveBeenCalledWith(
      'user-1',
      SessionRevokeReason.PASSWORD_CHANGE,
      'tx-manager',
      'current-sid',
    );
    expect(sessions.writeRevocationState).toHaveBeenCalledWith(['other-sid']);
  });

  it('requires valid TOTP or recovery code on changePassword when twoFactorEnabled is true', async () => {
    usersService.findUserById.mockResolvedValue({
      ...activeUser,
      twoFactorEnabled: true,
    });

    await expect(
      service.changePassword(
        { userId: 'user-1', sessionId: 'current-sid' },
        {
          currentPassword: 'Old-Password-1!',
          newPassword: 'New-Password-2!',
          confirmPassword: 'New-Password-2!',
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });
    expect(hashing.hash).not.toHaveBeenCalled();
    expect(credentials.updatePasswordHash).not.toHaveBeenCalled();

    await expect(
      service.changePassword(
        { userId: 'user-1', sessionId: 'current-sid' },
        {
          currentPassword: 'Old-Password-1!',
          newPassword: 'New-Password-2!',
          confirmPassword: 'New-Password-2!',
          code: '123456',
          recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });
    expect(hashing.hash).not.toHaveBeenCalled();

    totpService.verifyUserTotp.mockRejectedValueOnce(
      AppException.badRequest(ErrorCode.OTP_INVALID, 'error.otp.invalid'),
    );
    await expect(
      service.changePassword(
        { userId: 'user-1', sessionId: 'current-sid' },
        {
          currentPassword: 'Old-Password-1!',
          newPassword: 'New-Password-2!',
          confirmPassword: 'New-Password-2!',
          code: '000000',
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID, status: 400 });
    expect(credentials.updatePasswordHash).not.toHaveBeenCalled();
    expect(sessions.writeRevocationState).not.toHaveBeenCalled();

    totpService.verifyUserTotp.mockRejectedValueOnce(
      AppException.tooManyRequests(ErrorCode.RATE_LIMITED, 'error.otp.locked', 60_000),
    );
    await expect(
      service.changePassword(
        { userId: 'user-1', sessionId: 'current-sid' },
        {
          currentPassword: 'Old-Password-1!',
          newPassword: 'New-Password-2!',
          confirmPassword: 'New-Password-2!',
          code: '123456',
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, status: 429 });
    expect(credentials.updatePasswordHash).not.toHaveBeenCalled();

    await expect(
      service.changePassword(
        { userId: 'user-1', sessionId: 'current-sid' },
        {
          currentPassword: 'Old-Password-1!',
          newPassword: 'New-Password-2!',
          confirmPassword: 'New-Password-2!',
          code: '123456',
        },
      ),
    ).resolves.toEqual({ changed: true });
    expect(totpService.verifyUserTotp).toHaveBeenCalledWith(
      'user-1',
      '123456',
      'tx-manager',
    );

    await expect(
      service.changePassword(
        { userId: 'user-1', sessionId: 'current-sid' },
        {
          currentPassword: 'Old-Password-1!',
          newPassword: 'New-Password-2!',
          confirmPassword: 'New-Password-2!',
          recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
        },
      ),
    ).resolves.toEqual({ changed: true });
    expect(totpService.consumeRecoveryCode).toHaveBeenCalledWith(
      'user-1',
      'AAAA-BBBB-CCCC-DDDD',
      'tx-manager',
    );
  });

  it('creates an initial user_credentials row during confirmPasswordReset for an active verified passwordless user', async () => {
    credentials.findByUserIdForUpdate.mockResolvedValueOnce(null);
    const token = `11111111-1111-4111-8111-111111111111.${'A'.repeat(43)}`;

    await expect(
      service.confirmPasswordReset({
        token,
        newPassword: 'Initial-Password-1!',
        confirmPassword: 'Initial-Password-1!',
      }),
    ).resolves.toEqual({ changed: true });

    expect(credentials.createCredential).toHaveBeenCalledWith(
      {
        userId: 'user-1',
        passwordHash: 'new-hash',
        pepperVersion: 1,
      },
      'tx-manager',
    );
    expect(credentials.updatePasswordHash).not.toHaveBeenCalled();
    expect(sessions.revokeUserSessionsInTransaction).toHaveBeenCalledWith(
      'user-1',
      SessionRevokeReason.PASSWORD_RESET,
      'tx-manager',
    );
    expect(sessions.writeRevocationState).toHaveBeenCalledWith(['other-sid']);
  });

  it('rejects confirmPasswordReset if the user became suspended or deleted before confirmation', async () => {
    usersService.findUserById.mockResolvedValueOnce({
      ...activeUser,
      status: UserStatus.SUSPENDED,
    });
    const token = `11111111-1111-4111-8111-111111111111.${'A'.repeat(43)}`;

    await expect(
      service.confirmPasswordReset({
        token,
        newPassword: 'Initial-Password-1!',
        confirmPassword: 'Initial-Password-1!',
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_RESET_TOKEN_INVALID,
      status: 401,
    });
    expect(credentials.createCredential).not.toHaveBeenCalled();
  });

  it('caps PasswordReset emails to 1 per 60s cooldown and 5 per hour for an existing user while returning { accepted: true }', async () => {
    vi.useFakeTimers();
    try {
      usersService.findByNormalizedEmail.mockResolvedValue(activeUser);
      const enqueuePasswordResetEmail = vi.fn().mockResolvedValue(undefined);
      const invalidateUnusedForUser = vi.fn().mockResolvedValue(0);
      const saveResetToken = vi.fn().mockResolvedValue({});

      const cooldownUntilByKey = new Map<string, number>();
      const resendStateByKey = new Map<string, { count: number; expiresAt: number }>();

      const mockOtpService = {
        acquireMailSlot: vi.fn(async (email: string, purpose: string) => {
          const now = Date.now();
          const key = `${email.trim().toLowerCase()}:${purpose}`;
          if ((cooldownUntilByKey.get(key) ?? 0) > now) return null;
          const prev = resendStateByKey.get(key);
          const win =
            !prev || prev.expiresAt <= now
              ? { count: 0, expiresAt: now + 3_600_000 }
              : prev;
          win.count += 1;
          resendStateByKey.set(key, win);
          if (win.count > 5) return null;
          cooldownUntilByKey.set(key, now + 60_000);
          return { cooldownKey: `${key}:cd`, resendKey: `${key}:rs`, token: 't' };
        }),
        releaseMailSlot: vi.fn().mockResolvedValue(undefined),
      };

      const resetService = new PasswordManagementService(
        usersService as unknown as UsersService,
        {
          ...resetTokens,
          invalidateUnusedForUser,
          save: saveResetToken,
          invalidateIfUnused: vi.fn().mockResolvedValue(true),
        } as unknown as PasswordResetTokenRepository,
        credentials as unknown as UserCredentialRepository,
        credentialVerification as unknown as CredentialVerificationService,
        hashing as unknown as HashingService,
        {
          ...pepper,
          hash: vi.fn(() => ({ hash: Buffer.alloc(32, 7), version: 1 })),
        } as unknown as PepperService,
        transactions as unknown as TransactionService,
        sessions as unknown as SessionsService,
        { enqueuePasswordResetEmail } as unknown as MailProducer,
        totpService as unknown as TotpService,
        {
          getOrThrow: vi.fn((k: string) =>
            k === 'PASSWORD_RESET_TTL_SECONDS'
              ? 3600
              : k === 'PASSWORD_RESET_PATH'
                ? '/custom-reset'
                : 'http://localhost:3000',
          ),
        } as unknown as ConfigService<EnvConfig, true>,
        { securityEvent: vi.fn() } as unknown as AppLogger,
        {
          recordInTransaction: vi.fn().mockResolvedValue(undefined),
          emitPostTx: vi.fn(),
        } as never,
        mockOtpService as never,
      );

      // 10 requests within 60s -> only 1 real 'send' payload & 1 token saved
      for (let i = 0; i < 10; i++) {
        const pending = resetService.requestPasswordReset('Jane@Example.test');
        await vi.advanceTimersByTimeAsync(250);
        await expect(pending).resolves.toEqual({ accepted: true });
      }

      const sendCallsInFirstMinute = enqueuePasswordResetEmail.mock.calls.filter(
        ([arg]) => (arg as { type: string }).type === 'send',
      );
      expect(sendCallsInFirstMinute).toHaveLength(1);
      expect(
        (sendCallsInFirstMinute[0][0] as { resetUrl: string }).resetUrl,
      ).toContain('http://localhost:3000/custom-reset?token=');
      expect(saveResetToken).toHaveBeenCalledTimes(1);
      expect(saveResetToken).toHaveBeenCalledWith(
        expect.objectContaining({ redirectPath: '/custom-reset' }),
        'tx-manager',
      );

      // Advance past 60s 6 more times within 3600s -> capped at 5 'send' emails total
      for (let w = 0; w < 6; w++) {
        await vi.advanceTimersByTimeAsync(61_000);
        const pending = resetService.requestPasswordReset('jane@example.test');
        await vi.advanceTimersByTimeAsync(250);
        await expect(pending).resolves.toEqual({ accepted: true });
      }

      const totalSendCalls = enqueuePasswordResetEmail.mock.calls.filter(
        ([arg]) => (arg as { type: string }).type === 'send',
      );
      expect(totalSendCalls).toHaveLength(5);
      expect(saveResetToken).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });
});
