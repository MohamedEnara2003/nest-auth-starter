import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import type { AppLogger } from '@common/logger/logger.service.js';
import { DeviceTypeEnum } from '@common/enums/device.enum.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import type { IGeoInfo } from '@common/types/geo.model.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import type { EnvConfig } from '@config/env.schema.js';
import type { CookieService } from '@infrastructure/cookies/cookie.service.js';
import type { TransactionService } from '@infrastructure/database/transaction.service.js';
import type { MailProducer } from '@infrastructure/mail/mail.producer.js';
import { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import type { AuthSessionIssuer } from '@modules/iam/auth/services/auth-session-issuer.service.js';
import type { LoginChallengeService } from '@modules/iam/auth/services/login-challenge.service.js';
import type { UserOAuthAccountRepository } from '@modules/iam/oauth/repositories/user-oauth-account.repository.js';
import type { GoogleOidcClientService } from '@modules/iam/oauth/services/google-oidc-client.service.js';
import type { OAuthAccountService } from '@modules/iam/oauth/services/oauth-account.service.js';
import type { OAuthStateService } from '@modules/iam/oauth/services/oauth-state.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import type { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import type { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import type { UsersService } from '@modules/iam/users/users.service.js';
import type { ConfigService } from '@nestjs/config';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { QueryFailedError } from 'typeorm';
import { OAuthAuthService } from './oauth-auth.service.js';

describe('OAuthAuthService', () => {
  let service: OAuthAuthService;
  let googleOidc: {
    isConfigured: ReturnType<typeof vi.fn>;
    buildAuthorizationUrl: ReturnType<typeof vi.fn>;
    exchangeAuthorizationCode: ReturnType<typeof vi.fn>;
  };
  let oauthState: {
    createTxState: ReturnType<typeof vi.fn>;
    claimTxState: ReturnType<typeof vi.fn>;
    releaseTxState: ReturnType<typeof vi.fn>;
    consumeTxState: ReturnType<typeof vi.fn>;
    createHandoff: ReturnType<typeof vi.fn>;
    claimHandoff: ReturnType<typeof vi.fn>;
    releaseHandoff: ReturnType<typeof vi.fn>;
    consumeHandoff: ReturnType<typeof vi.fn>;
  };
  let oauthAccountService: {
    linkAccount: ReturnType<typeof vi.fn>;
  };
  let oauthAccountRepo: {
    findByProviderSubject: ReturnType<typeof vi.fn>;
    touchLastLogin: ReturnType<typeof vi.fn>;
  };
  let usersService: {
    findUserById: ReturnType<typeof vi.fn>;
    findByNormalizedEmail: ReturnType<typeof vi.fn>;
    createUser: ReturnType<typeof vi.fn>;
    recordLogin: ReturnType<typeof vi.fn>;
  };
  let sessionsService: {
    lockUserSessions: ReturnType<typeof vi.fn>;
    enforceActiveSessionLimitInTransaction: ReturnType<typeof vi.fn>;
    revokeSession: ReturnType<typeof vi.fn>;
  };
  let authSessionIssuer: {
    createSessionWithin: ReturnType<typeof vi.fn>;
    finalize: ReturnType<typeof vi.fn>;
  };
  let loginChallenges: {
    create: ReturnType<typeof vi.fn>;
  };
  let totpService: {
    hasActiveCredential: ReturnType<typeof vi.fn>;
  };
  let transactionService: {
    runInTransaction: ReturnType<typeof vi.fn>;
  };
  let cookieService: {
    setOAuthTxCookie: ReturnType<typeof vi.fn>;
    clearOAuthTxCookie: ReturnType<typeof vi.fn>;
    getOAuthTxCookie: ReturnType<typeof vi.fn>;
    setOAuthHandoffCookie: ReturnType<typeof vi.fn>;
    clearOAuthHandoffCookie: ReturnType<typeof vi.fn>;
    getOAuthHandoffCookie: ReturnType<typeof vi.fn>;
  };
  let mailProducer: {
    enqueueOAuthNotice: ReturnType<typeof vi.fn>;
  };
  let logger: {
    warn: ReturnType<typeof vi.fn>;
    authEvent: ReturnType<typeof vi.fn>;
    securityEvent: ReturnType<typeof vi.fn>;
  };

  const deviceInfo: IDeviceInfo = {
    ipAddress: '203.0.113.10',
    userAgent: 'OAuth-Test-Agent/1.0',
    deviceType: DeviceTypeEnum.DESKTOP,
    deviceName: 'Chrome on Windows',
    deviceId: 'dev-1',
    browser: 'Chrome',
    os: 'Windows',
  };

  const emptyGeo: IGeoInfo = {
    country: null,
    region: null,
    city: null,
    timezone: null,
    source: 'none',
  };

  const activeUser = {
    id: 'user-1',
    email: 'alice@example.test',
    displayName: 'Alice',
    locale: SupportedLanguage.EN,
    role: SystemRoleEnum.USER,
    status: UserStatus.ACTIVE,
    emailVerifiedAt: new Date('2026-11-20T00:00:00.000Z'),
    twoFactorEnabled: false,
  };

  const verifiedProfile = {
    provider: OAuthProvider.GOOGLE,
    providerSubject: 'google-sub-1',
    email: 'alice@example.test',
    displayName: 'Alice',
    locale: SupportedLanguage.EN,
  };

  const makeReply = () => {
    const reply = {
      header: vi.fn().mockReturnThis(),
      redirect: vi.fn().mockReturnThis(),
      request: { cookies: {} } as unknown as FastifyRequest,
    };
    return reply;
  };

  beforeEach(() => {
    googleOidc = {
      isConfigured: vi.fn().mockReturnValue(true),
      buildAuthorizationUrl: vi.fn().mockResolvedValue({
        authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=s1',
        state: 's1',
        nonce: 'n1',
        codeVerifier: 'v1',
      }),
      exchangeAuthorizationCode: vi.fn().mockResolvedValue(verifiedProfile),
    };
    oauthState = {
      createTxState: vi.fn().mockResolvedValue({
        browserBinding: 'tx-binding',
        expiresAt: new Date(Date.now() + 300_000),
      }),
      claimTxState: vi.fn().mockResolvedValue({
        claimId: 'claim-1',
        state: {
          provider: OAuthProvider.GOOGLE,
          mode: 'login',
          codeVerifier: 'v1',
          nonce: 'n1',
          bindingHash: 'b'.repeat(64),
          issuedAt: new Date().toISOString(),
        },
      }),
      releaseTxState: vi.fn().mockResolvedValue(undefined),
      consumeTxState: vi.fn().mockResolvedValue(true),
      createHandoff: vi.fn().mockResolvedValue({
        handoffCode: 'handoff-code-1',
        handoffBinding: 'handoff-binding-1',
        expiresAt: new Date(Date.now() + 60_000),
      }),
      claimHandoff: vi.fn().mockResolvedValue({
        claimId: 'h-claim-1',
        handoff: {
          userId: 'user-1',
          provider: OAuthProvider.GOOGLE,
          bindingHash: 'h'.repeat(64),
          uaHash: 'u'.repeat(64),
          issuedAt: new Date().toISOString(),
        },
      }),
      releaseHandoff: vi.fn().mockResolvedValue(undefined),
      consumeHandoff: vi.fn().mockResolvedValue(true),
    };
    oauthAccountService = {
      linkAccount: vi.fn().mockResolvedValue({ id: 'link-1' }),
    };
    oauthAccountRepo = {
      findByProviderSubject: vi.fn().mockResolvedValue(null),
      touchLastLogin: vi.fn().mockResolvedValue(undefined),
    };
    usersService = {
      findUserById: vi.fn().mockResolvedValue(activeUser),
      findByNormalizedEmail: vi.fn().mockResolvedValue(null),
      createUser: vi.fn().mockResolvedValue(activeUser),
      recordLogin: vi.fn().mockResolvedValue(undefined),
    };
    sessionsService = {
      lockUserSessions: vi.fn().mockResolvedValue(undefined),
      enforceActiveSessionLimitInTransaction: vi.fn().mockResolvedValue([]),
      revokeSession: vi.fn().mockResolvedValue(undefined),
    };
    authSessionIssuer = {
      createSessionWithin: vi.fn().mockResolvedValue({
        sessionId: 'sess-1',
        accessToken: 'jwt-1',
        expiresAt: new Date('2026-11-23T01:00:00.000Z'),
      }),
      finalize: vi.fn(
        async (
          session: { accessToken: string; expiresAt: Date },
          _reply: FastifyReply,
          hooks?: {
            beforeActivation?: () => Promise<void>;
            afterActivation?: () => Promise<void>;
          },
        ) => {
          await hooks?.beforeActivation?.();
          await hooks?.afterActivation?.();
          return {
            accessToken: session.accessToken,
            expiresAt: session.expiresAt,
          };
        },
      ),
    };
    loginChallenges = {
      create: vi.fn().mockResolvedValue({
        challengeId: 'challenge-1',
        expiresAt: new Date('2026-11-23T00:05:00.000Z'),
      }),
    };
    totpService = {
      hasActiveCredential: vi.fn().mockResolvedValue(true),
    };
    transactionService = {
      runInTransaction: vi.fn(async (work: (em: unknown) => Promise<unknown>) =>
        work('tx-manager'),
      ),
    };
    cookieService = {
      setOAuthTxCookie: vi.fn(),
      clearOAuthTxCookie: vi.fn(),
      getOAuthTxCookie: vi.fn().mockReturnValue('tx-binding'),
      setOAuthHandoffCookie: vi.fn(),
      clearOAuthHandoffCookie: vi.fn(),
      getOAuthHandoffCookie: vi.fn().mockReturnValue('handoff-binding-1'),
    };
    mailProducer = {
      enqueueOAuthNotice: vi.fn().mockResolvedValue(undefined),
    };
    logger = {
      warn: vi.fn(),
      authEvent: vi.fn(),
      securityEvent: vi.fn(),
    };

    const config = {
      get: vi.fn((key: string) => {
        if (key === 'OAUTH_FRONTEND_REDIRECT_URL') {
          return 'https://app.example.test/auth/oauth/callback';
        }
        if (key === 'OAUTH_FRONTEND_LINK_REDIRECT_URL') {
          return 'https://app.example.test/settings/security';
        }
        return undefined;
      }),
      getOrThrow: vi.fn((key: string) => {
        if (key === 'APP_URL') return 'https://app.example.test';
        if (key === 'MAX_ACTIVE_SESSIONS') return 5;
        throw new Error(`Unexpected config key ${key}`);
      }),
    };

    service = new OAuthAuthService(
      googleOidc as unknown as GoogleOidcClientService,
      oauthState as unknown as OAuthStateService,
      oauthAccountService as unknown as OAuthAccountService,
      oauthAccountRepo as unknown as UserOAuthAccountRepository,
      usersService as unknown as UsersService,
      sessionsService as unknown as SessionsService,
      authSessionIssuer as unknown as AuthSessionIssuer,
      loginChallenges as unknown as LoginChallengeService,
      totpService as unknown as TotpService,
      transactionService as unknown as TransactionService,
      cookieService as unknown as CookieService,
      mailProducer as unknown as MailProducer,
      config as unknown as ConfigService<EnvConfig, true>,
      logger as unknown as AppLogger,
      {
        recordInTransaction: vi.fn().mockResolvedValue(undefined),
        emitPostTx: vi.fn(),
      } as never,
    );
  });

  it('redirects with #error=provider_unavailable when Google OAuth is disabled', async () => {
    googleOidc.isConfigured.mockReturnValue(false);
    const reply = makeReply();

    await service.authorize(
      OAuthProvider.GOOGLE,
      reply as unknown as FastifyReply,
    );

    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(reply.header).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
    expect(reply.redirect).toHaveBeenCalledWith(
      'https://app.example.test/auth/oauth/callback#error=provider_unavailable',
      302,
    );
  });

  it('sets oauth_tx cookie and redirects to Google on authorize', async () => {
    const reply = makeReply();

    await service.authorize(
      OAuthProvider.GOOGLE,
      reply as unknown as FastifyReply,
    );

    expect(oauthState.createTxState).toHaveBeenCalledWith({
      provider: OAuthProvider.GOOGLE,
      mode: 'login',
      state: 's1',
      codeVerifier: 'v1',
      nonce: 'n1',
    });
    expect(cookieService.setOAuthTxCookie).toHaveBeenCalledWith(
      reply,
      'tx-binding',
    );
    expect(reply.redirect).toHaveBeenCalledWith(
      'https://accounts.google.com/o/oauth2/v2/auth?state=s1',
      302,
    );
  });

  it('consumes state and redirects #error=access_denied when user cancels at Google', async () => {
    const reply = makeReply();
    const request = {
      url: '/api/v1/auth/oauth/google/callback?error=access_denied&state=s1',
    } as FastifyRequest;

    await service.callback(
      OAuthProvider.GOOGLE,
      request,
      deviceInfo,
      emptyGeo,
      reply as unknown as FastifyReply,
    );

    expect(cookieService.clearOAuthTxCookie).toHaveBeenCalledWith(reply);
    expect(oauthState.consumeTxState).toHaveBeenCalledWith('s1', 'claim-1');
    expect(googleOidc.exchangeAuthorizationCode).not.toHaveBeenCalled();
    expect(reply.redirect).toHaveBeenCalledWith(
      'https://app.example.test/auth/oauth/callback#error=access_denied',
      302,
    );
  });

  it('maps unverified and missing email claims from OIDC exchange to allowlisted error fragments', async () => {
    const replyUnverified = makeReply();
    googleOidc.exchangeAuthorizationCode.mockRejectedValueOnce(
      AppException.forbidden(ErrorCode.AUTH_OAUTH_EMAIL_UNVERIFIED),
    );
    await service.callback(
      OAuthProvider.GOOGLE,
      {
        url: '/api/v1/auth/oauth/google/callback?code=c1&state=s1',
      } as FastifyRequest,
      deviceInfo,
      emptyGeo,
      replyUnverified as unknown as FastifyReply,
    );
    expect(replyUnverified.redirect).toHaveBeenCalledWith(
      'https://app.example.test/auth/oauth/callback#error=email_unverified',
      302,
    );

    const replyMissing = makeReply();
    googleOidc.exchangeAuthorizationCode.mockRejectedValueOnce(
      AppException.badRequest(ErrorCode.AUTH_OAUTH_EMAIL_MISSING),
    );
    await service.callback(
      OAuthProvider.GOOGLE,
      {
        url: '/api/v1/auth/oauth/google/callback?code=c2&state=s1',
      } as FastifyRequest,
      deviceInfo,
      emptyGeo,
      replyMissing as unknown as FastifyReply,
    );
    expect(replyMissing.redirect).toHaveBeenCalledWith(
      'https://app.example.test/auth/oauth/callback#error=email_missing',
      302,
    );
  });

  it('provisions a new passwordless user and redirects with #code fragment only', async () => {
    const reply = makeReply();
    await service.callback(
      OAuthProvider.GOOGLE,
      {
        url: '/api/v1/auth/oauth/google/callback?code=auth-code&state=s1&scope=openid+email',
      } as FastifyRequest,
      deviceInfo,
      emptyGeo,
      reply as unknown as FastifyReply,
    );

    expect(usersService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'alice@example.test',
        displayName: 'Alice',
        locale: SupportedLanguage.EN,
        markEmailVerified: true,
      }),
      'tx-manager',
    );
    expect(oauthAccountService.linkAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        provider: OAuthProvider.GOOGLE,
        providerSubject: 'google-sub-1',
        providerEmail: 'alice@example.test',
      }),
      'tx-manager',
    );
    expect(cookieService.setOAuthHandoffCookie).toHaveBeenCalledWith(
      reply,
      'handoff-binding-1',
    );
    expect(reply.redirect).toHaveBeenCalledWith(
      'https://app.example.test/auth/oauth/callback#code=handoff-code-1',
      302,
    );
  });

  it('rejects email collision with existing active user without auto-linking', async () => {
    usersService.findByNormalizedEmail.mockResolvedValueOnce(activeUser);
    const reply = makeReply();

    await service.callback(
      OAuthProvider.GOOGLE,
      {
        url: '/api/v1/auth/oauth/google/callback?code=auth-code&state=s1',
      } as FastifyRequest,
      deviceInfo,
      emptyGeo,
      reply as unknown as FastifyReply,
    );

    expect(usersService.createUser).not.toHaveBeenCalled();
    expect(oauthAccountService.linkAccount).not.toHaveBeenCalled();
    expect(reply.redirect).toHaveBeenCalledWith(
      'https://app.example.test/auth/oauth/callback#error=account_link_required',
      302,
    );
  });

  it('retries login resolution when concurrent first-login hits provider_subject_uq', async () => {
    const uniqueError = new QueryFailedError('INSERT', [], {
      code: '23505',
      constraint: 'user_oauth_accounts_provider_subject_uq',
    });
    oauthAccountRepo.findByProviderSubject
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'link-existing', userId: 'user-1' });
    oauthAccountService.linkAccount.mockRejectedValueOnce(uniqueError);

    const reply = makeReply();
    await service.callback(
      OAuthProvider.GOOGLE,
      {
        url: '/api/v1/auth/oauth/google/callback?code=auth-code&state=s1',
      } as FastifyRequest,
      deviceInfo,
      emptyGeo,
      reply as unknown as FastifyReply,
    );

    expect(oauthAccountRepo.touchLastLogin).toHaveBeenCalledWith(
      'link-existing',
      'alice@example.test',
      'tx-manager',
    );
    expect(reply.redirect).toHaveBeenCalledWith(
      'https://app.example.test/auth/oauth/callback#code=handoff-code-1',
      302,
    );
  });

  it('completes link mode callback, enqueues linked notice, and maps cross-user sub conflict', async () => {
    oauthState.claimTxState.mockResolvedValueOnce({
      claimId: 'link-claim-1',
      state: {
        provider: OAuthProvider.GOOGLE,
        mode: 'link',
        userId: 'user-1',
        codeVerifier: 'v1',
        nonce: 'n1',
        bindingHash: 'b'.repeat(64),
        issuedAt: new Date().toISOString(),
      },
    });
    const reply = makeReply();

    await service.callback(
      OAuthProvider.GOOGLE,
      {
        url: '/api/v1/auth/oauth/google/callback?code=auth-code&state=s1',
      } as FastifyRequest,
      deviceInfo,
      emptyGeo,
      reply as unknown as FastifyReply,
    );

    expect(mailProducer.enqueueOAuthNotice).toHaveBeenCalledWith({
      email: 'alice@example.test',
      userName: 'Alice',
      provider: 'Google',
      variant: 'linked',
      lang: SupportedLanguage.EN,
    });
    expect(reply.redirect).toHaveBeenCalledWith(
      'https://app.example.test/settings/security#status=linked',
      302,
    );

    oauthState.claimTxState.mockResolvedValueOnce({
      claimId: 'link-claim-2',
      state: {
        provider: OAuthProvider.GOOGLE,
        mode: 'link',
        userId: 'user-2',
        codeVerifier: 'v2',
        nonce: 'n2',
        bindingHash: 'b'.repeat(64),
        issuedAt: new Date().toISOString(),
      },
    });
    oauthAccountService.linkAccount.mockRejectedValueOnce(
      new QueryFailedError('INSERT', [], {
        code: '23505',
        constraint: 'user_oauth_accounts_provider_subject_uq',
      }),
    );
    const conflictReply = makeReply();
    await service.callback(
      OAuthProvider.GOOGLE,
      {
        url: '/api/v1/auth/oauth/google/callback?code=auth-code&state=s2',
      } as FastifyRequest,
      deviceInfo,
      emptyGeo,
      conflictReply as unknown as FastifyReply,
    );
    expect(conflictReply.redirect).toHaveBeenCalledWith(
      'https://app.example.test/settings/security#error=account_link_required',
      302,
    );
  });

  it('exchanges handoff code for session tokens and revokes evicted sessions', async () => {
    sessionsService.enforceActiveSessionLimitInTransaction.mockResolvedValueOnce(
      ['evicted-1'],
    );
    const reply = makeReply();

    const result = await service.exchange(
      { code: 'handoff-code-1' },
      deviceInfo,
      reply as unknown as FastifyReply,
    );

    expect(result).toEqual({
      accessToken: 'jwt-1',
      expiresAt: new Date('2026-11-23T01:00:00.000Z'),
    });
    expect(oauthState.consumeHandoff).toHaveBeenCalledWith(
      'handoff-code-1',
      'h-claim-1',
    );
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      'evicted-1',
      SessionRevokeReason.MAX_SESSIONS_EXCEEDED,
      'user-1',
    );
    expect(cookieService.clearOAuthHandoffCookie).toHaveBeenCalledWith(reply);
  });

  it('returns LoginChallengeResult when twoFactorEnabled is true and fails closed if TOTP credential is missing', async () => {
    usersService.findUserById.mockResolvedValue({
      ...activeUser,
      twoFactorEnabled: true,
    });
    const reply = makeReply();

    const result = await service.exchange(
      { code: 'handoff-code-1' },
      deviceInfo,
      reply as unknown as FastifyReply,
    );

    expect(result).toEqual({
      requiresVerification: true,
      challengeId: 'challenge-1',
      expiresAt: new Date('2026-11-23T00:05:00.000Z'),
    });
    expect(authSessionIssuer.finalize).not.toHaveBeenCalled();

    totpService.hasActiveCredential.mockResolvedValueOnce(false);
    await expect(
      service.exchange(
        { code: 'handoff-code-1' },
        deviceInfo,
        makeReply() as unknown as FastifyReply,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_INVALID_CREDENTIALS,
      status: 401,
    });
  });

  it('returns 404 RESOURCE_NOT_FOUND on exchange when Google OAuth is disabled', async () => {
    googleOidc.isConfigured.mockReturnValue(false);
    await expect(
      service.exchange(
        { code: 'handoff-code-1' },
        deviceInfo,
        makeReply() as unknown as FastifyReply,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      status: 404,
    });
  });

  it('rejects suspended user inside exchange transaction', async () => {
    usersService.findUserById.mockResolvedValueOnce({
      ...activeUser,
      status: UserStatus.SUSPENDED,
    });

    await expect(
      service.exchange(
        { code: 'handoff-code-1' },
        deviceInfo,
        makeReply() as unknown as FastifyReply,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_ACCOUNT_SUSPENDED,
      status: 401,
    });
  });
});
