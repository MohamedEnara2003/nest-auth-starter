import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { QueryFailedError } from 'typeorm';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import type { IGeoInfo } from '@common/types/geo.model.js';
import type { SupportedLanguage } from '@common/types/i18n.type.js';
import type { EnvConfig } from '@config/env.schema.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import { hashMailRecipient } from '@infrastructure/mail/utils/mail-recipient-hash.util.js';
import { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import type { LoginResult } from '@modules/iam/auth/interfaces/login.interface.js';
import { AuthSessionIssuer } from '@modules/iam/auth/services/auth-session-issuer.service.js';
import { LoginChallengeService } from '@modules/iam/auth/services/login-challenge.service.js';
import type { OAuthCallbackErrorCode } from '@modules/iam/oauth/constants/oauth.constants.js';
import type { OAuthExchangeDto } from '@modules/iam/oauth/dtos/oauth-exchange.dto.js';
import type {
  OAuthTxMode,
  VerifiedOidcProfile,
} from '@modules/iam/oauth/interfaces/oauth.interface.js';
import { UserOAuthAccountRepository } from '@modules/iam/oauth/repositories/user-oauth-account.repository.js';
import { GoogleOidcClientService } from '@modules/iam/oauth/services/google-oidc-client.service.js';
import { OAuthAccountService } from '@modules/iam/oauth/services/oauth-account.service.js';
import { OAuthStateService } from '@modules/iam/oauth/services/oauth-state.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { SignupGeoSource } from '@modules/iam/users/enums/signup-geo-source.enum.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import type { CreateUserGeo } from '@modules/iam/users/interfaces/create-user.interface.js';
import { UsersService } from '@modules/iam/users/users.service.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditService } from '@modules/iam/auth-audit/services/auth-audit.service.js';

const PG_UNIQUE_VIOLATION = '23505';
const CONSTRAINT_PROVIDER_SUBJECT = 'user_oauth_accounts_provider_subject_uq';
const CONSTRAINT_USER_PROVIDER = 'user_oauth_accounts_user_provider_uq';
const CONSTRAINT_USERS_EMAIL = 'users_email_uq';

const PROVIDER_DISPLAY_NAMES: Record<OAuthProvider, string> = {
  [OAuthProvider.GOOGLE]: 'Google',
};

type ResolveLoginOutcome =
  | { userId: string }
  | { error: OAuthCallbackErrorCode };

type LinkOutcome =
  | {
      user: {
        id: string;
        email: string;
        displayName: string | null;
        locale: string;
      };
    }
  | { error: OAuthCallbackErrorCode };

@Injectable()
export class OAuthAuthService {
  constructor(
    private readonly googleOidc: GoogleOidcClientService,
    private readonly oauthState: OAuthStateService,
    private readonly oauthAccountService: OAuthAccountService,
    private readonly oauthAccountRepo: UserOAuthAccountRepository,
    private readonly usersService: UsersService,
    private readonly sessionsService: SessionsService,
    private readonly authSessionIssuer: AuthSessionIssuer,
    private readonly loginChallenges: LoginChallengeService,
    private readonly totpService: TotpService,
    private readonly transactionService: TransactionService,
    private readonly cookieService: CookieService,
    private readonly mailProducer: MailProducer,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly logger: AppLogger,
    private readonly authAudit: AuthAuditService,
  ) {}

  async authorize(
    provider: OAuthProvider,
    reply: FastifyReply,
  ): Promise<void> {
    this.setRedirectSecurityHeaders(reply);

    if (provider !== OAuthProvider.GOOGLE || !this.googleOidc.isConfigured()) {
      this.emitOAuthLoginFailed(provider, 'login', 'provider_unavailable');
      reply.redirect(
        this.buildFrontendErrorUrl('login', 'provider_unavailable'),
        302,
      );
      return;
    }

    let authRequest: Awaited<
      ReturnType<GoogleOidcClientService['buildAuthorizationUrl']>
    >;
    try {
      authRequest = await this.googleOidc.buildAuthorizationUrl();
    } catch {
      this.emitOAuthLoginFailed(provider, 'login', 'failed');
      reply.redirect(this.buildFrontendErrorUrl('login', 'failed'), 302);
      return;
    }

    const { browserBinding } = await this.oauthState.createTxState({
      provider,
      mode: 'login',
      state: authRequest.state,
      codeVerifier: authRequest.codeVerifier,
      nonce: authRequest.nonce,
    });

    this.cookieService.setOAuthTxCookie(reply, browserBinding);
    reply.redirect(authRequest.authorizationUrl, 302);
  }

  async callback(
    provider: OAuthProvider,
    request: FastifyRequest,
    deviceInfo: IDeviceInfo,
    geo: IGeoInfo,
    reply: FastifyReply,
  ): Promise<void> {
    this.setRedirectSecurityHeaders(reply);
    this.cookieService.clearOAuthTxCookie(reply);

    let mode: OAuthTxMode = 'login';
    try {
      if (
        provider !== OAuthProvider.GOOGLE ||
        !this.googleOidc.isConfigured()
      ) {
        this.emitOAuthLoginFailed(
          provider,
          'login',
          'provider_unavailable',
          deviceInfo,
        );
        reply.redirect(
          this.buildFrontendErrorUrl('login', 'provider_unavailable'),
          302,
        );
        return;
      }

      const rawQuery = this.extractRawQuery(request.url);
      const queryParams = new URLSearchParams(rawQuery);
      const rawState = queryParams.get('state') ?? '';
      const rawError = queryParams.get('error');
      const browserBinding = this.cookieService.getOAuthTxCookie(request);

      const claimed = await this.oauthState.claimTxState(
        rawState,
        browserBinding,
      );
      if (!claimed) {
        this.emitOAuthLoginFailed(
          provider,
          'login',
          'state_invalid',
          deviceInfo,
        );
        reply.redirect(
          this.buildFrontendErrorUrl('login', 'state_invalid'),
          302,
        );
        return;
      }

      mode = claimed.state.mode;
      let consumed = false;

      try {
        if (claimed.state.provider !== provider) {
          this.emitOAuthLoginFailed(provider, mode, 'state_invalid', deviceInfo);
          reply.redirect(
            this.buildFrontendErrorUrl(mode, 'state_invalid'),
            302,
          );
          return;
        }

        if (rawError) {
          consumed = await this.oauthState.consumeTxState(
            rawState,
            claimed.claimId,
          );
          const errorCode: OAuthCallbackErrorCode =
            rawError === 'access_denied' ? 'access_denied' : 'failed';
          this.emitOAuthLoginFailed(provider, mode, errorCode, deviceInfo);
          reply.redirect(this.buildFrontendErrorUrl(mode, errorCode), 302);
          return;
        }

        let profile: VerifiedOidcProfile;
        try {
          profile = await this.googleOidc.exchangeAuthorizationCode({
            rawQuery,
            codeVerifier: claimed.state.codeVerifier,
            expectedState: rawState,
            expectedNonce: claimed.state.nonce,
          });
        } catch (error) {
          consumed = await this.oauthState.consumeTxState(
            rawState,
            claimed.claimId,
          );
          const mappedError = this.mapOidcExchangeError(error);
          this.emitOAuthLoginFailed(provider, mode, mappedError, deviceInfo);
          reply.redirect(this.buildFrontendErrorUrl(mode, mappedError), 302);
          return;
        }

        consumed = await this.oauthState.consumeTxState(
          rawState,
          claimed.claimId,
        );
        if (!consumed) {
          this.emitOAuthLoginFailed(provider, mode, 'state_invalid', deviceInfo);
          reply.redirect(
            this.buildFrontendErrorUrl(mode, 'state_invalid'),
            302,
          );
          return;
        }

        if (mode === 'link') {
          await this.completeLinkCallback(
            claimed.state.userId,
            provider,
            profile,
            reply,
          );
          return;
        }

        await this.completeLoginCallback(
          provider,
          profile,
          deviceInfo,
          geo,
          reply,
        );
      } finally {
        if (!consumed) {
          await this.oauthState
            .releaseTxState(rawState, claimed.claimId)
            .catch((err: unknown) => {
              this.logger.warn('Failed to release OAuth transaction claim', {
                provider,
                reason: err instanceof Error ? err.name : 'unknown',
              });
            });
        }
      }
    } catch {
      this.emitOAuthLoginFailed(provider, mode, 'failed', deviceInfo);
      reply.redirect(this.buildFrontendErrorUrl(mode, 'failed'), 302);
    }
  }

  async exchange(
    dto: OAuthExchangeDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<LoginResult> {
    if (!this.googleOidc.isConfigured()) {
      throw AppException.notFound(ErrorCode.RESOURCE_NOT_FOUND);
    }

    const handoffBinding = this.cookieService.getOAuthHandoffCookie(
      reply.request,
    );
    let claimed: Awaited<ReturnType<OAuthStateService['claimHandoff']>> = null;
    let consumed = false;

    try {
      claimed = await this.oauthState.claimHandoff(
        dto.code,
        handoffBinding,
        deviceInfo.userAgent,
      );
      if (!claimed) {
        this.emitOAuthLoginFailed(
          OAuthProvider.GOOGLE,
          'login',
          'state_invalid',
          deviceInfo,
        );
        throw this.invalidOAuthState();
      }

      const maxActiveSessions = this.config.getOrThrow('MAX_ACTIVE_SESSIONS', {
        infer: true,
      });

      const txResult = await this.transactionService.runInTransaction(
        async (entityManager) => {
          await this.sessionsService.lockUserSessions(
            claimed!.handoff.userId,
            entityManager,
          );
          const lockedUser = await this.usersService.findUserById(
            claimed!.handoff.userId,
            entityManager,
          );
          if (!lockedUser || lockedUser.status === UserStatus.DELETED) {
            this.authAudit.emitPostTx(
              {
                eventType: AuthAuditEventType.OAUTH_LOGIN_FAILED,
                outcome: AuthAuditOutcome.FAILURE,
                severity: AuthAuditSeverity.WARN,
                userId: claimed!.handoff.userId,
                failureReason: 'account_unavailable',
                metadata: {
                  provider: claimed!.handoff.provider,
                  mode: 'login',
                },
                ipAddress: deviceInfo.ipAddress,
                userAgent: deviceInfo.userAgent,
                deviceId: deviceInfo.deviceId,
              },
              entityManager,
            );
            throw this.invalidCredentials();
          }
          if (lockedUser.status === UserStatus.SUSPENDED) {
            this.authAudit.emitPostTx(
              {
                eventType: AuthAuditEventType.OAUTH_LOGIN_FAILED,
                outcome: AuthAuditOutcome.FAILURE,
                severity: AuthAuditSeverity.WARN,
                userId: lockedUser.id,
                failureReason: 'account_suspended',
                metadata: {
                  provider: claimed!.handoff.provider,
                  mode: 'login',
                },
                ipAddress: deviceInfo.ipAddress,
                userAgent: deviceInfo.userAgent,
                deviceId: deviceInfo.deviceId,
              },
              entityManager,
            );
            throw AppException.unauthorized(ErrorCode.AUTH_ACCOUNT_SUSPENDED);
          }
          if (
            lockedUser.status !== UserStatus.ACTIVE ||
            !lockedUser.emailVerifiedAt
          ) {
            this.authAudit.emitPostTx(
              {
                eventType: AuthAuditEventType.OAUTH_LOGIN_FAILED,
                outcome: AuthAuditOutcome.FAILURE,
                severity: AuthAuditSeverity.WARN,
                userId: lockedUser.id,
                failureReason: 'account_unavailable',
                metadata: {
                  provider: claimed!.handoff.provider,
                  mode: 'login',
                },
                ipAddress: deviceInfo.ipAddress,
                userAgent: deviceInfo.userAgent,
                deviceId: deviceInfo.deviceId,
              },
              entityManager,
            );
            throw this.invalidCredentials();
          }

          if (lockedUser.twoFactorEnabled) {
            const hasTotp = await this.totpService.hasActiveCredential(
              lockedUser.id,
              entityManager,
            );
            if (!hasTotp) {
              this.authAudit.emitPostTx(
                {
                  eventType: AuthAuditEventType.TOTP_CREDENTIAL_MISSING,
                  outcome: AuthAuditOutcome.FAILURE,
                  severity: AuthAuditSeverity.CRITICAL,
                  userId: lockedUser.id,
                  metadata: { flow: 'oauth' },
                  ipAddress: deviceInfo.ipAddress,
                  userAgent: deviceInfo.userAgent,
                  deviceId: deviceInfo.deviceId,
                },
                entityManager,
              );
              throw this.invalidCredentials();
            }
            return {
              requiresChallenge: true as const,
              user: lockedUser,
            };
          }

          const created = await this.authSessionIssuer.createSessionWithin(
            entityManager,
            { id: lockedUser.id, role: lockedUser.role },
            deviceInfo,
          );
          await this.usersService.recordLogin(lockedUser.id, entityManager);
          const evicted =
            await this.sessionsService.enforceActiveSessionLimitInTransaction(
              lockedUser.id,
              maxActiveSessions,
              entityManager,
            );
          await this.authAudit.recordInTransaction(
            {
              eventType: AuthAuditEventType.OAUTH_LOGIN_SUCCESS,
              outcome: AuthAuditOutcome.SUCCESS,
              severity: AuthAuditSeverity.INFO,
              userId: lockedUser.id,
              sessionId: created.sessionId,
              metadata: {
                provider: claimed!.handoff.provider,
                evictedSessionCount: evicted.length,
              },
              ipAddress: deviceInfo.ipAddress,
              userAgent: deviceInfo.userAgent,
              deviceId: deviceInfo.deviceId,
            },
            entityManager,
          );

          return {
            requiresChallenge: false as const,
            session: created,
            user: lockedUser,
            evictedSessionIds: evicted,
          };
        },
      );

      if (txResult.requiresChallenge) {
        const didConsume = await this.oauthState.consumeHandoff(
          dto.code,
          claimed.claimId,
        );
        if (!didConsume) {
          this.emitOAuthLoginFailed(
            claimed.handoff.provider,
            'login',
            'state_invalid',
            deviceInfo,
            txResult.user.id,
          );
          throw this.invalidOAuthState();
        }
        consumed = true;

        const challenge = await this.loginChallenges.create(
          txResult.user.id,
          this.userAgentHash(deviceInfo.userAgent),
        );
        this.authAudit.emitPostTx({
          eventType: AuthAuditEventType.LOGIN_CHALLENGE_ISSUED,
          outcome: AuthAuditOutcome.SUCCESS,
          severity: AuthAuditSeverity.INFO,
          userId: txResult.user.id,
          metadata: {
            primaryMethod: 'oauth',
            provider: claimed.handoff.provider,
          },
          ipAddress: deviceInfo.ipAddress,
          userAgent: deviceInfo.userAgent,
          deviceId: deviceInfo.deviceId,
        });

        return {
          requiresVerification: true,
          challengeId: challenge.challengeId,
          expiresAt: challenge.expiresAt,
        };
      }

      try {
        return await this.authSessionIssuer.finalize(txResult.session, reply, {
          beforeActivation: async () => {
            const didConsume = await this.oauthState.consumeHandoff(
              dto.code,
              claimed!.claimId,
            );
            if (!didConsume) {
              throw this.invalidOAuthState();
            }
            consumed = true;
          },
          afterActivation: async () => {
            for (const evictedId of txResult.evictedSessionIds) {
              await this.sessionsService.revokeSession(
                evictedId,
                SessionRevokeReason.MAX_SESSIONS_EXCEEDED,
                txResult.user.id,
              );
            }
          },
        });
      } catch (finalizeError) {
        this.authAudit.emitPostTx({
          eventType: AuthAuditEventType.OAUTH_LOGIN_FAILED,
          outcome: AuthAuditOutcome.FAILURE,
          severity: AuthAuditSeverity.WARN,
          userId: txResult.user.id,
          failureReason: 'activation_failed',
          metadata: {
            provider: claimed.handoff.provider,
            mode: 'login',
            compensatedSessionId: txResult.session.sessionId,
          },
          ipAddress: deviceInfo.ipAddress,
          userAgent: deviceInfo.userAgent,
          deviceId: deviceInfo.deviceId,
        });
        throw finalizeError;
      }
    } finally {
      if (claimed && !consumed) {
        await this.oauthState
          .releaseHandoff(dto.code, claimed.claimId)
          .catch((err: unknown) => {
            this.logger.warn('Failed to release OAuth handoff claim', {
              reason: err instanceof Error ? err.name : 'unknown',
            });
          });
      }
      this.cookieService.clearOAuthHandoffCookie(reply);
    }
  }

  private async completeLinkCallback(
    userId: string | undefined,
    provider: OAuthProvider,
    profile: VerifiedOidcProfile,
    reply: FastifyReply,
  ): Promise<void> {
    if (!userId) {
      reply.redirect(this.buildFrontendErrorUrl('link', 'state_invalid'), 302);
      return;
    }

    let outcome: LinkOutcome;
    try {
      outcome = await this.transactionService.runInTransaction(
        async (entityManager): Promise<LinkOutcome> => {
          await this.sessionsService.lockUserSessions(userId, entityManager);
          const lockedUser = await this.usersService.findUserById(
            userId,
            entityManager,
          );
          if (!lockedUser || lockedUser.status === UserStatus.DELETED) {
            return { error: 'account_unavailable' };
          }
          if (lockedUser.status === UserStatus.SUSPENDED) {
            return { error: 'account_suspended' };
          }
          if (
            lockedUser.status !== UserStatus.ACTIVE ||
            !lockedUser.emailVerifiedAt
          ) {
            return { error: 'account_unavailable' };
          }

          await this.oauthAccountService.linkAccount(
            {
              userId: lockedUser.id,
              provider,
              providerSubject: profile.providerSubject,
              providerEmail: profile.email,
              lastLoginAt: null,
            },
            entityManager,
          );
          await this.authAudit.recordInTransaction(
            {
              eventType: AuthAuditEventType.OAUTH_LINKED,
              outcome: AuthAuditOutcome.SUCCESS,
              severity: AuthAuditSeverity.INFO,
              userId: lockedUser.id,
              metadata: { provider },
            },
            entityManager,
          );

          return {
            user: {
              id: lockedUser.id,
              email: lockedUser.email,
              displayName: lockedUser.displayName,
              locale: lockedUser.locale,
            },
          };
        },
      );
    } catch (error) {
      const constraint = this.extractUniqueConstraint(error);
      if (constraint === CONSTRAINT_PROVIDER_SUBJECT) {
        this.authAudit.emitPostTx({
          eventType: AuthAuditEventType.OAUTH_LINK_FAILED,
          outcome: AuthAuditOutcome.FAILURE,
          severity: AuthAuditSeverity.WARN,
          userId,
          failureReason: 'account_link_required',
          metadata: { provider },
        });
        reply.redirect(
          this.buildFrontendErrorUrl('link', 'account_link_required'),
          302,
        );
        return;
      }
      if (constraint === CONSTRAINT_USER_PROVIDER) {
        this.authAudit.emitPostTx({
          eventType: AuthAuditEventType.OAUTH_LINK_FAILED,
          outcome: AuthAuditOutcome.FAILURE,
          severity: AuthAuditSeverity.WARN,
          userId,
          failureReason: 'already_linked',
          metadata: { provider },
        });
        reply.redirect(this.buildFrontendErrorUrl('link', 'failed'), 302);
        return;
      }
      throw error;
    }

    if ('error' in outcome) {
      this.authAudit.emitPostTx({
        eventType: AuthAuditEventType.OAUTH_LINK_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId,
        failureReason: outcome.error,
        metadata: { provider },
      });
      reply.redirect(this.buildFrontendErrorUrl('link', outcome.error), 302);
      return;
    }

    await this.enqueueOAuthLinkedNoticeSafe(
      outcome.user.id,
      outcome.user.email,
      outcome.user.displayName,
      provider,
      outcome.user.locale as SupportedLanguage,
    );

    reply.redirect(`${this.frontendLinkRedirectUrl}#status=linked`, 302);
  }

  private async completeLoginCallback(
    provider: OAuthProvider,
    profile: VerifiedOidcProfile,
    deviceInfo: IDeviceInfo,
    geo: IGeoInfo,
    reply: FastifyReply,
  ): Promise<void> {
    const outcome = await this.resolveOrProvisionLoginUser(
      provider,
      profile,
      deviceInfo,
      geo,
    );

    if ('error' in outcome) {
      this.emitOAuthLoginFailed(
        provider,
        'login',
        outcome.error,
        deviceInfo,
        null,
        profile.email,
      );
      reply.redirect(this.buildFrontendErrorUrl('login', outcome.error), 302);
      return;
    }

    const { handoffCode, handoffBinding } = await this.oauthState.createHandoff(
      {
        userId: outcome.userId,
        provider,
        userAgent: deviceInfo.userAgent,
      },
    );

    this.cookieService.setOAuthHandoffCookie(reply, handoffBinding);
    reply.redirect(
      `${this.frontendRedirectUrl}#code=${encodeURIComponent(handoffCode)}`,
      302,
    );
  }

  private async resolveOrProvisionLoginUser(
    provider: OAuthProvider,
    profile: VerifiedOidcProfile,
    deviceInfo: IDeviceInfo,
    geo: IGeoInfo,
    allowRetry = true,
  ): Promise<ResolveLoginOutcome> {
    try {
      return await this.transactionService.runInTransaction(
        async (entityManager): Promise<ResolveLoginOutcome> => {
          const existingLink =
            await this.oauthAccountRepo.findByProviderSubject(
              provider,
              profile.providerSubject,
              entityManager,
            );

          if (existingLink) {
            const owner = await this.usersService.findUserById(
              existingLink.userId,
              entityManager,
            );
            if (!owner || owner.status === UserStatus.DELETED) {
              return { error: 'account_unavailable' };
            }
            if (owner.status === UserStatus.SUSPENDED) {
              return { error: 'account_suspended' };
            }
            if (owner.status !== UserStatus.ACTIVE || !owner.emailVerifiedAt) {
              return { error: 'account_unavailable' };
            }

            await this.oauthAccountRepo.touchLastLogin(
              existingLink.id,
              profile.email,
              entityManager,
            );
            return { userId: owner.id };
          }

          const existingUser = await this.usersService.findByNormalizedEmail(
            profile.email,
            entityManager,
          );
          if (existingUser) {
            if (existingUser.status === UserStatus.SUSPENDED) {
              return { error: 'account_suspended' };
            }
            if (existingUser.status === UserStatus.DELETED) {
              return { error: 'account_unavailable' };
            }
            return { error: 'account_link_required' };
          }

          const createdUser = await this.usersService.createUser(
            {
              email: profile.email,
              displayName: profile.displayName,
              locale: profile.locale,
              markEmailVerified: true,
              geo: this.toCreateUserGeo(deviceInfo, geo),
            },
            entityManager,
          );

          await this.oauthAccountService.linkAccount(
            {
              userId: createdUser.id,
              provider,
              providerSubject: profile.providerSubject,
              providerEmail: profile.email,
              lastLoginAt: new Date(),
            },
            entityManager,
          );
          await this.authAudit.recordInTransaction(
            {
              eventType: AuthAuditEventType.OAUTH_SIGNUP_PROVISIONED,
              outcome: AuthAuditOutcome.SUCCESS,
              severity: AuthAuditSeverity.INFO,
              userId: createdUser.id,
              metadata: { provider },
              ipAddress: deviceInfo.ipAddress,
              userAgent: deviceInfo.userAgent,
              deviceId: deviceInfo.deviceId,
            },
            entityManager,
          );

          return { userId: createdUser.id };
        },
      );
    } catch (error) {
      const constraint = this.extractUniqueConstraint(error);
      if (constraint === CONSTRAINT_PROVIDER_SUBJECT && allowRetry) {
        return this.resolveOrProvisionLoginUser(
          provider,
          profile,
          deviceInfo,
          geo,
          false,
        );
      }
      if (constraint === CONSTRAINT_USERS_EMAIL) {
        return { error: 'account_link_required' };
      }
      throw error;
    }
  }

  private async enqueueOAuthLinkedNoticeSafe(
    userId: string,
    email: string,
    displayName: string | null,
    provider: OAuthProvider,
    lang: SupportedLanguage,
  ): Promise<void> {
    try {
      await this.mailProducer.enqueueOAuthNotice({
        email,
        userName: displayName ?? undefined,
        provider: PROVIDER_DISPLAY_NAMES[provider],
        variant: 'linked',
        lang,
      });
    } catch (error) {
      this.logger.securityEvent(
        'users.oauth_notice_failed',
        {
          actorId: userId,
          provider,
          variant: 'linked',
          recipientHash: hashMailRecipient(email),
          reason: error instanceof Error ? error.name : 'unknown',
        },
        'error',
      );
    }
  }

  private toCreateUserGeo(
    deviceInfo: IDeviceInfo,
    geo: IGeoInfo,
  ): CreateUserGeo | undefined {
    const signupIp =
      deviceInfo.ipAddress && deviceInfo.ipAddress !== 'unknown'
        ? deviceInfo.ipAddress
        : undefined;
    if (geo.source !== 'geoip-lite') {
      return signupIp ? { signupIp } : undefined;
    }
    return {
      ...(signupIp ? { signupIp } : {}),
      ...(geo.country ? { signupCountry: geo.country } : {}),
      ...(geo.region ? { signupRegion: geo.region } : {}),
      ...(geo.city ? { signupCity: geo.city } : {}),
      ...(geo.timezone ? { signupTimezone: geo.timezone } : {}),
      signupGeoSource: SignupGeoSource.GEOIP_LITE,
      signupGeoResolvedAt: new Date(),
    };
  }

  private mapOidcExchangeError(error: unknown): OAuthCallbackErrorCode {
    if (error instanceof AppException) {
      if (error.code === ErrorCode.AUTH_OAUTH_EMAIL_UNVERIFIED) {
        return 'email_unverified';
      }
      if (error.code === ErrorCode.AUTH_OAUTH_EMAIL_MISSING) {
        return 'email_missing';
      }
    }
    return 'failed';
  }

  private extractUniqueConstraint(error: unknown): string | undefined {
    if (!(error instanceof QueryFailedError)) return undefined;
    const driverError = error.driverError as {
      code?: string;
      constraint?: string;
    };
    return driverError.code === PG_UNIQUE_VIOLATION
      ? driverError.constraint
      : undefined;
  }

  private extractRawQuery(url: string): string {
    const queryIndex = url.indexOf('?');
    return queryIndex >= 0 ? url.slice(queryIndex) : '';
  }

  private setRedirectSecurityHeaders(reply: FastifyReply): void {
    reply.header('Cache-Control', 'no-store');
    reply.header('Referrer-Policy', 'no-referrer');
  }

  private buildFrontendErrorUrl(
    mode: OAuthTxMode,
    errorCode: OAuthCallbackErrorCode,
  ): string {
    const base =
      mode === 'link'
        ? this.frontendLinkRedirectUrl
        : this.frontendRedirectUrl;
    return `${base}#error=${errorCode}`;
  }

  private get frontendRedirectUrl(): string {
    const configured = this.config.get('OAUTH_FRONTEND_REDIRECT_URL', {
      infer: true,
    });
    if (configured) return configured;
    const appUrl = this.config.getOrThrow('APP_URL', { infer: true });
    return new URL('/auth/oauth/callback', appUrl).toString();
  }

  private get frontendLinkRedirectUrl(): string {
    const configured = this.config.get('OAUTH_FRONTEND_LINK_REDIRECT_URL', {
      infer: true,
    });
    if (configured) return configured;
    const appUrl = this.config.getOrThrow('APP_URL', { infer: true });
    return new URL('/settings/security', appUrl).toString();
  }

  private invalidOAuthState(): AppException {
    return AppException.unauthorized(
      ErrorCode.AUTH_OAUTH_STATE_INVALID,
      'error.oauth.stateInvalid',
    );
  }

  private invalidCredentials(): AppException {
    return AppException.unauthorized(
      ErrorCode.AUTH_INVALID_CREDENTIALS,
      'error.unauthorized',
    );
  }

  private emitOAuthLoginFailed(
    provider: OAuthProvider,
    mode: OAuthTxMode,
    failureReason: OAuthCallbackErrorCode,
    deviceInfo?: IDeviceInfo,
    userId: string | null = null,
    identifier?: string,
  ): void {
    this.authAudit.emitPostTx({
      eventType: AuthAuditEventType.OAUTH_LOGIN_FAILED,
      outcome: AuthAuditOutcome.FAILURE,
      severity: AuthAuditSeverity.WARN,
      userId,
      identifier,
      failureReason,
      metadata: { provider, mode },
      ...(deviceInfo
        ? {
            ipAddress: deviceInfo.ipAddress,
            userAgent: deviceInfo.userAgent,
            deviceId: deviceInfo.deviceId,
          }
        : {}),
    });
  }

  private userAgentHash(userAgent: string): string {
    return createHash('sha256').update(userAgent).digest('hex');
  }
}
