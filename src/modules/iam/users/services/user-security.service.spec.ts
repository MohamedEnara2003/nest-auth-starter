import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import type { EnvConfig } from '@config/env.schema.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { OTPTypeEnum } from '@common/enums/otp-type.enum.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { CredentialVerificationService } from '@modules/iam/credentials/services/credential-verification.service.js';
import { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import { UserOAuthAccountRepository } from '@modules/iam/oauth/repositories/user-oauth-account.repository.js';
import { GoogleOidcClientService } from '@modules/iam/oauth/services/google-oidc-client.service.js';
import { OAuthAccountService } from '@modules/iam/oauth/services/oauth-account.service.js';
import { OAuthStateService } from '@modules/iam/oauth/services/oauth-state.service.js';
import { OtpService } from '@modules/iam/otp/otp.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { ConfigService } from '@nestjs/config';
import type { FastifyReply } from 'fastify';
import { QueryFailedError } from 'typeorm';
import { UserStatus } from '../enums/user-status.enum.js';
import { UserRepository } from '../repositories/user.repository.js';
import { UserSecurityService } from './user-security.service.js';

describe('UserSecurityService', () => {
  let service: UserSecurityService;
  let userRepo: {
    findOne: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  let credentialVerification: {
    verifyPassword: ReturnType<typeof vi.fn>;
  };
  let otpService: {
    requestOTP: ReturnType<typeof vi.fn>;
    verifyOTP: ReturnType<typeof vi.fn>;
  };
  let cache: {
    set: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
    buildKey: ReturnType<typeof vi.fn>;
    runScript: ReturnType<typeof vi.fn>;
  };
  let pepperService: {
    hash: ReturnType<typeof vi.fn>;
  };
  let transactions: {
    runInTransaction: ReturnType<typeof vi.fn>;
  };
  let sessionsService: {
    lockUserSessions: ReturnType<typeof vi.fn>;
    revokeUserSessionsInTransaction: ReturnType<typeof vi.fn>;
    writeRevocationState: ReturnType<typeof vi.fn>;
  };
  let mailProducer: {
    enqueueEmailChangedNotice: ReturnType<typeof vi.fn>;
    enqueueTwoFactorNotice: ReturnType<typeof vi.fn>;
    enqueueOAuthNotice: ReturnType<typeof vi.fn>;
  };
  let totpService: {
    startEnrollment: ReturnType<typeof vi.fn>;
    claimPendingEnrollment: ReturnType<typeof vi.fn>;
    releasePendingEnrollment: ReturnType<typeof vi.fn>;
    consumePendingEnrollment: ReturnType<typeof vi.fn>;
    verifyPendingCode: ReturnType<typeof vi.fn>;
    persistEnrollment: ReturnType<typeof vi.fn>;
    verifyUserTotp: ReturnType<typeof vi.fn>;
    consumeRecoveryCode: ReturnType<typeof vi.fn>;
    removeAllForUser: ReturnType<typeof vi.fn>;
    clearPendingState: ReturnType<typeof vi.fn>;
    countRemainingRecoveryCodes: ReturnType<typeof vi.fn>;
    regenerateRecoveryCodes: ReturnType<typeof vi.fn>;
  };
  let oauthAccountService: {
    listForUser: ReturnType<typeof vi.fn>;
    unlinkAccount: ReturnType<typeof vi.fn>;
  };
  let oauthAccountRepo: {
    findByUserAndProvider: ReturnType<typeof vi.fn>;
    countForUser: ReturnType<typeof vi.fn>;
  };
  let userCredentialRepo: {
    existsForUser: ReturnType<typeof vi.fn>;
  };
  let googleOidc: {
    isConfigured: ReturnType<typeof vi.fn>;
    buildAuthorizationUrl: ReturnType<typeof vi.fn>;
  };
  let oauthState: {
    createTxState: ReturnType<typeof vi.fn>;
  };
  let cookieService: {
    setOAuthTxCookie: ReturnType<typeof vi.fn>;
  };
  let logger: {
    warn: ReturnType<typeof vi.fn>;
    securityEvent: ReturnType<typeof vi.fn>;
  };

  const activeUser = {
    id: 'user-1',
    email: 'old@example.test',
    displayName: 'Jane Doe',
    locale: SupportedLanguage.EN,
    status: UserStatus.ACTIVE,
    emailVerifiedAt: new Date('2026-11-20T00:00:00.000Z'),
    twoFactorEnabled: false,
  };

  beforeEach(() => {
    userRepo = {
      findOne: vi.fn().mockResolvedValue(activeUser),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    credentialVerification = {
      verifyPassword: vi.fn().mockResolvedValue({ id: 'cred-1' }),
    };
    otpService = {
      requestOTP: vi.fn().mockResolvedValue({ status: 'sent', cooldownMs: 60_000 }),
      verifyOTP: vi.fn().mockResolvedValue(undefined),
    };
    cache = {
      set: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(),
      del: vi.fn().mockResolvedValue(undefined),
      buildKey: vi.fn((segment: string, ns: string) => `${ns}:${segment}`),
      runScript: vi.fn().mockResolvedValue(1),
    };
    pepperService = {
      hash: vi.fn(() => ({ hash: Buffer.alloc(32, 0xaa), version: 1 })),
    };
    transactions = {
      runInTransaction: vi.fn(async (work: (em: unknown) => Promise<unknown>) =>
        work('tx-manager'),
      ),
    };
    sessionsService = {
      lockUserSessions: vi.fn().mockResolvedValue(undefined),
      revokeUserSessionsInTransaction: vi.fn().mockResolvedValue(['other-sid']),
      writeRevocationState: vi.fn().mockResolvedValue(undefined),
    };
    mailProducer = {
      enqueueEmailChangedNotice: vi.fn().mockResolvedValue(undefined),
      enqueueTwoFactorNotice: vi.fn().mockResolvedValue(undefined),
      enqueueOAuthNotice: vi.fn().mockResolvedValue(undefined),
    };
    totpService = {
      startEnrollment: vi.fn().mockResolvedValue({
        secret: 'JBSWY3DPEHPK3PXP',
        otpauthUri: 'otpauth://totp/App:old@example.test',
        qrCodeDataUrl: 'data:image/png;base64,abc',
        expiresAt: new Date(),
      }),
      claimPendingEnrollment: vi.fn().mockResolvedValue({
        claimId: 'claim-1',
        encryptedSecret: Buffer.alloc(44, 1),
        keyVersion: 1,
        operationId: 'op-1',
      }),
      releasePendingEnrollment: vi.fn().mockResolvedValue(undefined),
      consumePendingEnrollment: vi.fn().mockResolvedValue(true),
      verifyPendingCode: vi.fn().mockResolvedValue(1000),
      persistEnrollment: vi.fn().mockResolvedValue(['AAAA-BBBB-CCCC-DDDD']),
      verifyUserTotp: vi.fn().mockResolvedValue(undefined),
      consumeRecoveryCode: vi.fn().mockResolvedValue(8),
      removeAllForUser: vi.fn().mockResolvedValue(undefined),
      clearPendingState: vi.fn().mockResolvedValue(undefined),
      countRemainingRecoveryCodes: vi.fn().mockResolvedValue(7),
      regenerateRecoveryCodes: vi
        .fn()
        .mockResolvedValue(['EEEE-FFFF-GGGG-HHHH']),
    };
    oauthAccountService = {
      listForUser: vi.fn().mockResolvedValue([]),
      unlinkAccount: vi.fn().mockResolvedValue(true),
    };
    oauthAccountRepo = {
      findByUserAndProvider: vi.fn().mockResolvedValue(null),
      countForUser: vi.fn().mockResolvedValue(1),
    };
    userCredentialRepo = {
      existsForUser: vi.fn().mockResolvedValue(true),
    };
    googleOidc = {
      isConfigured: vi.fn().mockReturnValue(true),
      buildAuthorizationUrl: vi.fn().mockResolvedValue({
        authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=link-1',
        state: 'link-1',
        nonce: 'nonce-1',
        codeVerifier: 'verifier-1',
      }),
    };
    oauthState = {
      createTxState: vi.fn().mockResolvedValue({
        browserBinding: 'tx-binding-1',
        expiresAt: new Date('2026-11-23T01:00:00.000Z'),
      }),
    };
    cookieService = {
      setOAuthTxCookie: vi.fn(),
    };
    logger = {
      warn: vi.fn(),
      securityEvent: vi.fn(),
    };

    service = new UserSecurityService(
      userRepo as unknown as UserRepository,
      credentialVerification as unknown as CredentialVerificationService,
      otpService as unknown as OtpService,
      cache as unknown as CacheService,
      pepperService as unknown as PepperService,
      transactions as unknown as TransactionService,
      sessionsService as unknown as SessionsService,
      mailProducer as unknown as MailProducer,
      {
        getOrThrow: vi.fn(() => 300),
      } as unknown as ConfigService<EnvConfig, true>,
      logger as unknown as AppLogger,
      totpService as unknown as TotpService,
      oauthAccountService as unknown as OAuthAccountService,
      oauthAccountRepo as unknown as UserOAuthAccountRepository,
      userCredentialRepo as unknown as UserCredentialRepository,
      googleOidc as unknown as GoogleOidcClientService,
      oauthState as unknown as OAuthStateService,
      cookieService as unknown as CookieService,
      {
        recordInTransaction: vi.fn().mockResolvedValue(undefined),
        emitPostTx: vi.fn(),
      } as never,
    );
  });

  it('requests email change only after password check and stages scoped pending state', async () => {
    userRepo.findOne
      .mockResolvedValueOnce(activeUser)
      .mockResolvedValueOnce(null);

    await expect(
      service.requestEmailChange('user-1', {
        email: '  New@Example.Test ',
        password: 'Valid-Password-1!',
      }),
    ).resolves.toEqual({ accepted: true });

    expect(cache.set).toHaveBeenCalledWith(
      expect.stringContaining(':email-change-state'),
      expect.objectContaining({
        pendingEmail: 'new@example.test',
        operationId: expect.any(String),
      }),
      expect.objectContaining({ ttlSeconds: 300, jitterSeconds: 0 }),
    );
    expect(otpService.requestOTP).toHaveBeenCalledWith(
      'new@example.test',
      OTPTypeEnum.UPDATE_EMAIL,
      'Jane Doe',
      expect.stringMatching(/^user-1:/),
    );
  });

  it('returns accepted without sending OTP if target email belongs to another account', async () => {
    userRepo.findOne
      .mockResolvedValueOnce(activeUser)
      .mockResolvedValueOnce({ id: 'other-user' });

    await expect(
      service.requestEmailChange('user-1', {
        email: 'taken@example.test',
        password: 'Valid-Password-1!',
      }),
    ).resolves.toEqual({ accepted: true });

    expect(otpService.requestOTP).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('requires valid TOTP or recovery code on requestEmailChange when twoFactorEnabled is true', async () => {
    const totpUser = { ...activeUser, twoFactorEnabled: true };

    userRepo.findOne.mockResolvedValueOnce(totpUser);
    await expect(
      service.requestEmailChange('user-1', {
        email: 'next@example.test',
        password: 'Valid-Password-1!',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });

    userRepo.findOne.mockResolvedValueOnce(totpUser);
    await expect(
      service.requestEmailChange('user-1', {
        email: 'next@example.test',
        password: 'Valid-Password-1!',
        code: '123456',
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });

    const { AppException } = await import('@common/exceptions/app.exception.js');
    totpService.verifyUserTotp.mockRejectedValueOnce(
      AppException.badRequest(ErrorCode.OTP_INVALID, 'error.otp.invalid'),
    );
    userRepo.findOne
      .mockResolvedValueOnce(totpUser)
      .mockResolvedValueOnce(totpUser);
    await expect(
      service.requestEmailChange('user-1', {
        email: 'next@example.test',
        password: 'Valid-Password-1!',
        code: '000000',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.OTP_INVALID, status: 400 });
    expect(otpService.requestOTP).not.toHaveBeenCalled();

    totpService.verifyUserTotp.mockRejectedValueOnce(
      AppException.tooManyRequests(ErrorCode.RATE_LIMITED, 'error.otp.locked', 60_000),
    );
    userRepo.findOne
      .mockResolvedValueOnce(totpUser)
      .mockResolvedValueOnce(totpUser);
    await expect(
      service.requestEmailChange('user-1', {
        email: 'next@example.test',
        password: 'Valid-Password-1!',
        code: '123456',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, status: 429 });

    userRepo.findOne
      .mockResolvedValueOnce(totpUser)
      .mockResolvedValueOnce(totpUser)
      .mockResolvedValueOnce(null);
    await expect(
      service.requestEmailChange('user-1', {
        email: 'next@example.test',
        password: 'Valid-Password-1!',
        code: '123456',
      }),
    ).resolves.toEqual({ accepted: true });
    expect(totpService.verifyUserTotp).toHaveBeenCalledWith(
      'user-1',
      '123456',
      'tx-manager',
    );

    userRepo.findOne
      .mockResolvedValueOnce(totpUser)
      .mockResolvedValueOnce(totpUser)
      .mockResolvedValueOnce(null);
    await expect(
      service.requestEmailChange('user-1', {
        email: 'next2@example.test',
        password: 'Valid-Password-1!',
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
      }),
    ).resolves.toEqual({ accepted: true });
    expect(totpService.consumeRecoveryCode).toHaveBeenCalledWith(
      'user-1',
      'AAAA-BBBB-CCCC-DDDD',
      'tx-manager',
    );
  });

  it('confirms email change, revokes other sessions, fences Redis, and notifies both addresses', async () => {
    cache.get.mockResolvedValue({
      pendingEmail: 'new@example.test',
      operationId: 'op-123',
      issuedAt: new Date().toISOString(),
    });

    const result = await service.confirmEmailChange(
      { userId: 'user-1', sessionId: 'current-sid' },
      '123456',
    );

    expect(result).toEqual({ email: 'new@example.test' });
    expect(otpService.verifyOTP).toHaveBeenCalledWith(
      'new@example.test',
      '123456',
      OTPTypeEnum.UPDATE_EMAIL,
      'user-1:op-123',
    );
    expect(userRepo.update).toHaveBeenCalledWith(
      { id: 'user-1', status: UserStatus.ACTIVE },
      { email: 'new@example.test', emailVerifiedAt: expect.any(Date) },
      'tx-manager',
    );
    expect(sessionsService.revokeUserSessionsInTransaction).toHaveBeenCalledWith(
      'user-1',
      SessionRevokeReason.EMAIL_CHANGED,
      'tx-manager',
      'current-sid',
    );
    expect(sessionsService.writeRevocationState).toHaveBeenCalledWith([
      'other-sid',
    ]);
    expect(mailProducer.enqueueEmailChangedNotice).toHaveBeenCalledTimes(2);
    expect(mailProducer.enqueueEmailChangedNotice).toHaveBeenNthCalledWith(1, {
      email: 'old@example.test',
      userName: 'Jane Doe',
      variant: 'old',
      lang: SupportedLanguage.EN,
    });
    expect(mailProducer.enqueueEmailChangedNotice).toHaveBeenNthCalledWith(2, {
      email: 'new@example.test',
      userName: 'Jane Doe',
      variant: 'new',
      lang: SupportedLanguage.EN,
    });
  });

  it('maps users_email_uq race on confirm to AUTH_EMAIL_ALREADY_EXISTS without fencing sessions', async () => {
    cache.get.mockResolvedValue({
      pendingEmail: 'race@example.test',
      operationId: 'op-123',
      issuedAt: new Date().toISOString(),
    });
    const duplicate = new QueryFailedError('UPDATE', [], {
      code: '23505',
      constraint: 'users_email_uq',
    } as never);
    userRepo.update.mockRejectedValue(duplicate);

    await expect(
      service.confirmEmailChange(
        { userId: 'user-1', sessionId: 'current-sid' },
        '123456',
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_EMAIL_ALREADY_EXISTS,
    });
    expect(sessionsService.writeRevocationState).not.toHaveBeenCalled();
    expect(mailProducer.enqueueEmailChangedNotice).not.toHaveBeenCalled();
  });

  it('requests and confirms TOTP enrollment, returning 409 when already enabled and 400 when setup expired', async () => {
    userRepo.findOne.mockResolvedValueOnce({
      ...activeUser,
      twoFactorEnabled: true,
    });
    await expect(
      service.requestTotpEnrollment('user-1', 'Valid-Password-1!'),
    ).rejects.toMatchObject({
      code: ErrorCode.TWO_FACTOR_ALREADY_ENABLED,
      status: 409,
    });

    await service.requestTotpEnrollment('user-1', 'Valid-Password-1!');
    expect(totpService.startEnrollment).toHaveBeenCalledWith(
      'user-1',
      'old@example.test',
    );

    totpService.claimPendingEnrollment.mockResolvedValueOnce(null);
    await expect(
      service.confirmTotpEnrollment('user-1', '123456'),
    ).rejects.toMatchObject({
      code: ErrorCode.TWO_FACTOR_SETUP_EXPIRED,
      status: 400,
    });

    await expect(
      service.confirmTotpEnrollment('user-1', '123456'),
    ).resolves.toEqual({ recoveryCodes: ['AAAA-BBBB-CCCC-DDDD'] });
    expect(totpService.persistEnrollment).toHaveBeenCalledWith(
      'user-1',
      expect.any(Object),
      1000,
      'tx-manager',
    );
    expect(userRepo.update).toHaveBeenCalledWith(
      { id: 'user-1', status: UserStatus.ACTIVE, twoFactorEnabled: false },
      { twoFactorEnabled: true },
      'tx-manager',
    );
    expect(totpService.consumePendingEnrollment).toHaveBeenCalledWith(
      'user-1',
      'claim-1',
    );
    expect(mailProducer.enqueueTwoFactorNotice).toHaveBeenCalledWith({
      email: 'old@example.test',
      userName: 'Jane Doe',
      variant: 'enabled',
      lang: SupportedLanguage.EN,
    });
  });

  it('releases TOTP setup claim when confirm DB transaction rolls back', async () => {
    userRepo.update.mockRejectedValueOnce(new Error('db write failed'));

    await expect(
      service.confirmTotpEnrollment('user-1', '123456'),
    ).rejects.toThrow('db write failed');

    expect(totpService.releasePendingEnrollment).toHaveBeenCalledWith(
      'user-1',
      'claim-1',
    );
    expect(totpService.consumePendingEnrollment).not.toHaveBeenCalled();
    expect(mailProducer.enqueueTwoFactorNotice).not.toHaveBeenCalled();
  });

  it('disables TOTP with code or recoveryCode, revokes other sessions, fences Redis, and returns 409 when disabled', async () => {
    await expect(
      service.disableTotp(
        { userId: 'user-1', sessionId: 'current-sid' },
        { password: 'Valid-Password-1!', code: '123456' },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.TWO_FACTOR_NOT_ENABLED,
      status: 409,
    });

    userRepo.findOne.mockResolvedValue({
      ...activeUser,
      twoFactorEnabled: true,
    });
    await service.disableTotp(
      { userId: 'user-1', sessionId: 'current-sid' },
      { password: 'Valid-Password-1!', recoveryCode: 'AAAA-BBBB-CCCC-DDDD' },
    );

    expect(totpService.consumeRecoveryCode).toHaveBeenCalledWith(
      'user-1',
      'AAAA-BBBB-CCCC-DDDD',
      'tx-manager',
    );
    expect(totpService.removeAllForUser).toHaveBeenCalledWith(
      'user-1',
      'tx-manager',
    );
    expect(sessionsService.revokeUserSessionsInTransaction).toHaveBeenCalledWith(
      'user-1',
      SessionRevokeReason.TWO_FACTOR_DISABLED,
      'tx-manager',
      'current-sid',
    );
    expect(sessionsService.writeRevocationState).toHaveBeenCalledWith([
      'other-sid',
    ]);
    expect(totpService.clearPendingState).toHaveBeenCalledWith('user-1');
    expect(mailProducer.enqueueTwoFactorNotice).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'disabled' }),
    );
  });

  it('retrieves recovery code status and regenerates codes with TOTP verification', async () => {
    await expect(service.getRecoveryCodesStatus('user-1')).resolves.toEqual({
      remainingCount: 7,
    });

    userRepo.findOne.mockResolvedValue({
      ...activeUser,
      twoFactorEnabled: true,
    });
    await expect(
      service.regenerateRecoveryCodes('user-1', {
        password: 'Valid-Password-1!',
        code: '123456',
      }),
    ).resolves.toEqual({ recoveryCodes: ['EEEE-FFFF-GGGG-HHHH'] });
    expect(totpService.verifyUserTotp).toHaveBeenCalledWith(
      'user-1',
      '123456',
      'tx-manager',
    );
  });

  it('lists linked accounts, starts OAuth link with re-auth + TOTP step-up, and rejects already-linked or unconfigured', async () => {
    const accounts = [
      {
        provider: OAuthProvider.GOOGLE,
        providerEmail: 'old@example.test',
        linkedAt: new Date('2026-11-22T00:00:00.000Z'),
        lastLoginAt: null,
      },
    ];
    oauthAccountService.listForUser.mockResolvedValueOnce(accounts);
    await expect(service.listLinkedAccounts('user-1')).resolves.toEqual({
      accounts,
    });

    const reply = {} as FastifyReply;
    googleOidc.isConfigured.mockReturnValueOnce(false);
    await expect(
      service.startOAuthLink(
        'user-1',
        OAuthProvider.GOOGLE,
        { password: 'Valid-Password-1!' },
        reply,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.RESOURCE_NOT_FOUND, status: 404 });

    oauthAccountRepo.findByUserAndProvider.mockResolvedValueOnce({
      id: 'link-1',
    });
    await expect(
      service.startOAuthLink(
        'user-1',
        OAuthProvider.GOOGLE,
        { password: 'Valid-Password-1!' },
        reply,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_OAUTH_ALREADY_LINKED,
      status: 409,
    });

    userRepo.findOne.mockResolvedValue({
      ...activeUser,
      twoFactorEnabled: true,
    });
    await expect(
      service.startOAuthLink(
        'user-1',
        OAuthProvider.GOOGLE,
        { password: 'Valid-Password-1!' },
        reply,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });

    const started = await service.startOAuthLink(
      'user-1',
      OAuthProvider.GOOGLE,
      { password: 'Valid-Password-1!', code: '123456' },
      reply,
    );
    expect(started).toEqual({
      authorizationUrl:
        'https://accounts.google.com/o/oauth2/v2/auth?state=link-1',
      expiresAt: new Date('2026-11-23T01:00:00.000Z'),
    });
    expect(totpService.verifyUserTotp).toHaveBeenCalledWith(
      'user-1',
      '123456',
      'tx-manager',
    );
    expect(oauthState.createTxState).toHaveBeenCalledWith({
      provider: OAuthProvider.GOOGLE,
      mode: 'link',
      userId: 'user-1',
      state: 'link-1',
      codeVerifier: 'verifier-1',
      nonce: 'nonce-1',
    });
    expect(cookieService.setOAuthTxCookie).toHaveBeenCalledWith(
      reply,
      'tx-binding-1',
    );
  });

  it('checks last-auth-method before password on unlinkOAuthAccount and revokes other sessions with OAUTH_UNLINKED', async () => {
    const authUser = { userId: 'user-1', sessionId: 'current-sid' };

    // Not linked -> 404
    oauthAccountRepo.findByUserAndProvider.mockResolvedValueOnce(null);
    await expect(
      service.unlinkOAuthAccount(authUser, OAuthProvider.GOOGLE, {
        password: 'Valid-Password-1!',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.RESOURCE_NOT_FOUND, status: 404 });

    // Last auth method (passwordless with 1 linked account) -> 409 BEFORE Argon2 password check
    oauthAccountRepo.findByUserAndProvider.mockResolvedValueOnce({
      id: 'link-1',
    });
    userCredentialRepo.existsForUser.mockResolvedValueOnce(false);
    oauthAccountRepo.countForUser.mockResolvedValueOnce(1);
    await expect(
      service.unlinkOAuthAccount(authUser, OAuthProvider.GOOGLE, {
        password: 'Wrong-Password-1!',
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_OAUTH_LAST_AUTH_METHOD,
      status: 409,
    });
    expect(credentialVerification.verifyPassword).not.toHaveBeenCalled();

    // Happy path with password + TOTP step-up
    userRepo.findOne.mockResolvedValue({
      ...activeUser,
      twoFactorEnabled: true,
    });
    oauthAccountRepo.findByUserAndProvider.mockResolvedValue({ id: 'link-1' });
    userCredentialRepo.existsForUser.mockResolvedValue(true);
    oauthAccountRepo.countForUser.mockResolvedValue(1);

    await service.unlinkOAuthAccount(authUser, OAuthProvider.GOOGLE, {
      password: 'Valid-Password-1!',
      code: '123456',
    });

    expect(totpService.verifyUserTotp).toHaveBeenCalledWith(
      'user-1',
      '123456',
      'tx-manager',
    );
    expect(oauthAccountService.unlinkAccount).toHaveBeenCalledWith(
      'user-1',
      OAuthProvider.GOOGLE,
      'tx-manager',
    );
    expect(sessionsService.revokeUserSessionsInTransaction).toHaveBeenCalledWith(
      'user-1',
      SessionRevokeReason.OAUTH_UNLINKED,
      'tx-manager',
      'current-sid',
    );
    expect(sessionsService.writeRevocationState).toHaveBeenCalledWith([
      'other-sid',
    ]);
    expect(mailProducer.enqueueOAuthNotice).toHaveBeenCalledWith({
      email: 'old@example.test',
      userName: 'Jane Doe',
      provider: 'Google',
      variant: 'unlinked',
      lang: SupportedLanguage.EN,
    });
  });
});
