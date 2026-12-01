import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import { QueryFailedError } from 'typeorm';
import type { StepUpFlow } from '@common/events/security.events.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import type { SupportedLanguage } from '@common/types/i18n.type.js';
import type { EnvConfig } from '@config/env.schema.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import { hashMailRecipient } from '@infrastructure/mail/utils/mail-recipient-hash.util.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { PENDING_STATE_SCRIPTS } from '@infrastructure/redis/lua/pending-state.scripts.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { OTPTypeEnum } from '@common/enums/otp-type.enum.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { CredentialVerificationService } from '@modules/iam/credentials/services/credential-verification.service.js';
import { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import type { LinkedAccountView } from '@modules/iam/oauth/interfaces/oauth.interface.js';
import { UserOAuthAccountRepository } from '@modules/iam/oauth/repositories/user-oauth-account.repository.js';
import { GoogleOidcClientService } from '@modules/iam/oauth/services/google-oidc-client.service.js';
import { OAuthAccountService } from '@modules/iam/oauth/services/oauth-account.service.js';
import { OAuthStateService } from '@modules/iam/oauth/services/oauth-state.service.js';
import { OtpService } from '@modules/iam/otp/otp.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import type { TwoFactorNoticeVariant } from '@infrastructure/mail/types/mail.types.js';
import type { TotpSetupResult } from '@modules/iam/totp/interfaces/totp.interface.js';
import {
  assertSecondFactorPresent,
  verifySecondFactorStepUp,
} from '@modules/iam/totp/helpers/second-factor-step-up.helper.js';
import { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditService } from '@modules/iam/auth-audit/services/auth-audit.service.js';
import type { DisableTwoFactorDto } from '../dtos/disable-two-factor.dto.js';
import type { OAuthReauthenticateDto } from '../dtos/oauth-reauthenticate.dto.js';
import type { ReauthenticateWithTotpDto } from '../dtos/reauthenticate-totp.dto.js';
import type { RequestEmailChangeDto } from '../dtos/request-email-change.dto.js';
import { UserStatus } from '../enums/user-status.enum.js';
import { UserRepository } from '../repositories/user.repository.js';

const OAUTH_PROVIDER_DISPLAY_NAMES: Record<OAuthProvider, string> = {
  [OAuthProvider.GOOGLE]: 'Google',
};

interface EmailChangePendingState {
  pendingEmail: string;
  operationId: string;
  issuedAt: string;
}

@Injectable()
export class UserSecurityService {
  constructor(
    private readonly userRepo: UserRepository,
    private readonly credentialVerification: CredentialVerificationService,
    private readonly otpService: OtpService,
    private readonly cache: CacheService,
    private readonly redisKeyHasher: RedisKeyHasherService,
    private readonly transactions: TransactionService,
    private readonly sessionsService: SessionsService,
    private readonly mailProducer: MailProducer,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly logger: AppLogger,
    private readonly totpService: TotpService,
    private readonly oauthAccountService: OAuthAccountService,
    private readonly oauthAccountRepo: UserOAuthAccountRepository,
    private readonly userCredentialRepo: UserCredentialRepository,
    private readonly googleOidc: GoogleOidcClientService,
    private readonly oauthState: OAuthStateService,
    private readonly cookieService: CookieService,
    private readonly authAudit: AuthAuditService,
  ) {}

  async requestEmailChange(
    userId: string,
    dto: RequestEmailChangeDto,
  ): Promise<{ accepted: true }> {
    const user = await this.requireActiveVerifiedUser(userId);
    await this.verifyPasswordOrThrow(userId, dto.password, 'email_change');

    if (user.twoFactorEnabled) {
      assertSecondFactorPresent(dto);
    }

    const targetEmail = dto.email.trim().toLowerCase();

    if (user.twoFactorEnabled) {
      await this.transactions.runInTransaction(async (entityManager) => {
        await this.sessionsService.lockUserSessions(userId, entityManager);
        const lockedUser = await this.userRepo.findOne(
          { where: { id: userId } },
          entityManager,
        );
        if (
          !lockedUser ||
          lockedUser.status !== UserStatus.ACTIVE ||
          !lockedUser.emailVerifiedAt
        ) {
          throw this.invalidCredentials();
        }
        if (lockedUser.twoFactorEnabled) {
          await verifySecondFactorStepUp(
            this.totpService,
            userId,
            dto,
            entityManager,
          );
        }
        if (targetEmail === lockedUser.email) {
          throw AppException.conflict(ErrorCode.AUTH_EMAIL_ALREADY_EXISTS);
        }
      });
    } else if (targetEmail === user.email) {
      throw AppException.conflict(ErrorCode.AUTH_EMAIL_ALREADY_EXISTS);
    }

    const existingOwner = await this.userRepo.findOne({
      select: { id: true },
      where: { email: targetEmail },
    });
    if (existingOwner) {
      return { accepted: true };
    }

    const operationId = randomUUID();
    const [stateSegment, claimSegment] = this.emailChangeSegments(userId);
    await this.cache.set(
      stateSegment,
      {
        pendingEmail: targetEmail,
        operationId,
        issuedAt: new Date().toISOString(),
      } satisfies EmailChangePendingState,
      {
        namespace: REDIS_PREFIXES.AUTH,
        ttlSeconds: this.otpExpirationTime,
        jitterSeconds: 0,
      },
    );
    await this.cache.del(claimSegment, REDIS_PREFIXES.AUTH);

    try {
      await this.otpService.requestOTP(
        targetEmail,
        OTPTypeEnum.UPDATE_EMAIL,
        user.displayName ?? undefined,
        this.scopeId(userId, operationId),
      );
    } catch (error) {
      await this.cache.del(stateSegment, REDIS_PREFIXES.AUTH).catch((err) => {
        this.logger.warn('Failed to clear pending email-change state', {
          userId,
          reason: err instanceof Error ? err.name : 'unknown',
        });
      });
      throw error;
    }

    const stepUpMethod = !user.twoFactorEnabled
      ? 'none'
      : dto.recoveryCode
        ? 'recovery_code'
        : 'totp';
    this.authAudit.emitPostTx({
      eventType: AuthAuditEventType.EMAIL_CHANGE_REQUESTED,
      outcome: AuthAuditOutcome.SUCCESS,
      severity: AuthAuditSeverity.INFO,
      userId,
      metadata: { stepUpMethod },
    });

    return { accepted: true };
  }

  async resendEmailChange(userId: string): Promise<{ accepted: true }> {
    const user = await this.requireActiveVerifiedUser(userId);
    const [stateSegment] = this.emailChangeSegments(userId);
    const state = await this.cache.get<EmailChangePendingState>(
      stateSegment,
      REDIS_PREFIXES.AUTH,
    );
    if (!this.isValidEmailChangeState(state)) {
      throw this.invalidCode();
    }

    await this.otpService.requestOTP(
      state.pendingEmail,
      OTPTypeEnum.UPDATE_EMAIL,
      user.displayName ?? undefined,
      this.scopeId(userId, state.operationId),
    );
    return { accepted: true };
  }

  async confirmEmailChange(
    user: AuthenticatedUser,
    code: string,
  ): Promise<{ email: string }> {
    const [stateSegment, claimSegment] = this.emailChangeSegments(user.userId);
    const claimed = await this.claimState(stateSegment, claimSegment);
    if (!claimed) {
      throw this.invalidCode();
    }

    let consumed = false;
    try {
      const state = await this.cache.get<EmailChangePendingState>(
        stateSegment,
        REDIS_PREFIXES.AUTH,
      );
      if (!this.isValidEmailChangeState(state)) {
        throw this.invalidCode();
      }

      await this.requireActiveVerifiedUser(user.userId);
      await this.otpService.verifyOTP(
        state.pendingEmail,
        code,
        OTPTypeEnum.UPDATE_EMAIL,
        this.scopeId(user.userId, state.operationId),
      );

      consumed = await this.consumeState(
        stateSegment,
        claimSegment,
        claimed.claimId,
      );
      if (!consumed) {
        throw this.invalidCode();
      }

      const { previousEmail, displayName, locale, revokedSessionIds } =
        await this.commitEmailChange(
          user.userId,
          user.sessionId,
          state.pendingEmail,
        );

      await this.sessionsService.writeRevocationState(revokedSessionIds);
      await this.enqueueEmailChangedNotices(
        user.userId,
        previousEmail,
        state.pendingEmail,
        displayName,
        locale as SupportedLanguage,
      );

      return { email: state.pendingEmail };
    } finally {
      if (!consumed) {
        await this.releaseState(claimSegment, claimed.claimId).catch((err) => {
          this.logger.warn('Failed to release email-change claim', {
            userId: user.userId,
            reason: err instanceof Error ? err.name : 'unknown',
          });
        });
      }
    }
  }

  async requestTotpEnrollment(
    userId: string,
    password: string,
  ): Promise<TotpSetupResult> {
    const user = await this.requireActiveVerifiedUser(userId);
    await this.verifyPasswordOrThrow(userId, password, 'totp_setup');

    if (user.twoFactorEnabled) {
      throw AppException.conflict(
        ErrorCode.TWO_FACTOR_ALREADY_ENABLED,
        'error.twoFactor.alreadyEnabled',
      );
    }

    const setup = await this.totpService.startEnrollment(userId, user.email);
    this.authAudit.emitPostTx({
      eventType: AuthAuditEventType.TOTP_ENROLLMENT_STARTED,
      outcome: AuthAuditOutcome.SUCCESS,
      severity: AuthAuditSeverity.INFO,
      userId,
      metadata: {},
    });
    return setup;
  }

  async confirmTotpEnrollment(
    userId: string,
    code: string,
  ): Promise<{ recoveryCodes: string[] }> {
    const claim = await this.totpService.claimPendingEnrollment(userId);
    if (!claim) {
      throw AppException.badRequest(
        ErrorCode.TWO_FACTOR_SETUP_EXPIRED,
        'error.twoFactor.setupExpired',
      );
    }

    let committed = false;
    try {
      const user = await this.requireActiveVerifiedUser(userId);
      if (user.twoFactorEnabled) {
        throw AppException.conflict(
          ErrorCode.TWO_FACTOR_ALREADY_ENABLED,
          'error.twoFactor.alreadyEnabled',
        );
      }

      const matchedStep = await this.totpService.verifyPendingCode(
        userId,
        claim,
        code,
      );

      const recoveryCodes = await this.transactions.runInTransaction(
        async (entityManager) => {
          await this.sessionsService.lockUserSessions(userId, entityManager);
          const lockedUser = await this.userRepo.findOne(
            { where: { id: userId } },
            entityManager,
          );
          if (
            !lockedUser ||
            lockedUser.status !== UserStatus.ACTIVE ||
            !lockedUser.emailVerifiedAt
          ) {
            throw this.invalidCredentials();
          }
          if (lockedUser.twoFactorEnabled) {
            throw AppException.conflict(
              ErrorCode.TWO_FACTOR_ALREADY_ENABLED,
              'error.twoFactor.alreadyEnabled',
            );
          }

          const codes = await this.totpService.persistEnrollment(
            userId,
            claim,
            matchedStep,
            entityManager,
          );

          const updated = await this.userRepo.update(
            { id: userId, status: UserStatus.ACTIVE, twoFactorEnabled: false },
            { twoFactorEnabled: true },
            entityManager,
          );
          if (updated.affected !== 1) {
            throw AppException.conflict(
              ErrorCode.TWO_FACTOR_ALREADY_ENABLED,
              'error.twoFactor.alreadyEnabled',
            );
          }

          await this.authAudit.recordInTransaction(
            {
              eventType: AuthAuditEventType.TOTP_ENABLED,
              outcome: AuthAuditOutcome.SUCCESS,
              severity: AuthAuditSeverity.WARN,
              userId,
              metadata: {},
            },
            entityManager,
          );

          return codes;
        },
      );
      committed = true;

      const consumed = await this.totpService
        .consumePendingEnrollment(userId, claim.claimId)
        .catch(() => false);
      if (!consumed) {
        this.logger.warn('Pending TOTP setup state was not consumed cleanly', {
          userId,
        });
      }

      await this.enqueueTwoFactorNoticeSafe(
        userId,
        user.email,
        user.displayName,
        user.locale as SupportedLanguage,
        'enabled',
      );

      return { recoveryCodes };
    } finally {
      if (!committed) {
        await this.totpService
          .releasePendingEnrollment(userId, claim.claimId)
          .catch((err: unknown) => {
            this.logger.warn('Failed to release 2FA-enable claim', {
              userId,
              reason: err instanceof Error ? err.name : 'unknown',
            });
          });
      }
    }
  }

  async disableTotp(
    user: AuthenticatedUser,
    dto: DisableTwoFactorDto,
  ): Promise<void> {
    await this.verifyPasswordOrThrow(user.userId, dto.password, 'totp_disable');

    const { email, displayName, locale, revokedSessionIds } =
      await this.transactions.runInTransaction(async (entityManager) => {
        await this.sessionsService.lockUserSessions(user.userId, entityManager);
        const lockedUser = await this.userRepo.findOne(
          { where: { id: user.userId } },
          entityManager,
        );
        if (
          !lockedUser ||
          lockedUser.status !== UserStatus.ACTIVE ||
          !lockedUser.emailVerifiedAt
        ) {
          throw this.invalidCredentials();
        }
        if (!lockedUser.twoFactorEnabled) {
          throw AppException.conflict(
            ErrorCode.TWO_FACTOR_NOT_ENABLED,
            'error.twoFactor.notEnabled',
          );
        }

        await verifySecondFactorStepUp(
          this.totpService,
          user.userId,
          dto,
          entityManager,
        );

        await this.totpService.removeAllForUser(user.userId, entityManager);
        await this.userRepo.update(
          { id: user.userId, status: UserStatus.ACTIVE },
          { twoFactorEnabled: false },
          entityManager,
        );

        const revoked =
          await this.sessionsService.revokeUserSessionsInTransaction(
            user.userId,
            SessionRevokeReason.TWO_FACTOR_DISABLED,
            entityManager,
            user.sessionId,
          );

        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.TOTP_DISABLED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.CRITICAL,
            userId: user.userId,
            sessionId: user.sessionId,
            metadata: {
              stepUpMethod: dto.recoveryCode ? 'recovery_code' : 'totp',
              revokedSessionCount: revoked.length,
            },
          },
          entityManager,
        );

        return {
          email: lockedUser.email,
          displayName: lockedUser.displayName,
          locale: lockedUser.locale,
          revokedSessionIds: revoked,
        };
      });

    await this.sessionsService.writeRevocationState(revokedSessionIds);
    await this.totpService.clearPendingState(user.userId);
    await this.enqueueTwoFactorNoticeSafe(
      user.userId,
      email,
      displayName,
      locale as SupportedLanguage,
      'disabled',
    );
  }

  async getRecoveryCodesStatus(
    userId: string,
  ): Promise<{ remainingCount: number }> {
    await this.requireActiveVerifiedUser(userId);
    const remainingCount =
      await this.totpService.countRemainingRecoveryCodes(userId);
    return { remainingCount };
  }

  async regenerateRecoveryCodes(
    userId: string,
    dto: ReauthenticateWithTotpDto,
  ): Promise<{ recoveryCodes: string[] }> {
    await this.verifyPasswordOrThrow(
      userId,
      dto.password,
      'recovery_codes_regenerate',
    );

    const recoveryCodes = await this.transactions.runInTransaction(
      async (entityManager) => {
        await this.sessionsService.lockUserSessions(userId, entityManager);
        const lockedUser = await this.userRepo.findOne(
          { where: { id: userId } },
          entityManager,
        );
        if (
          !lockedUser ||
          lockedUser.status !== UserStatus.ACTIVE ||
          !lockedUser.emailVerifiedAt
        ) {
          throw this.invalidCredentials();
        }
        if (!lockedUser.twoFactorEnabled) {
          throw AppException.conflict(
            ErrorCode.TWO_FACTOR_NOT_ENABLED,
            'error.twoFactor.notEnabled',
          );
        }

        await this.totpService.verifyUserTotp(userId, dto.code, entityManager);
        const codes = await this.totpService.regenerateRecoveryCodes(
          userId,
          entityManager,
        );
        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.RECOVERY_CODES_REGENERATED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.WARN,
            userId,
            metadata: {},
          },
          entityManager,
        );
        return codes;
      },
    );

    return { recoveryCodes };
  }

  async listLinkedAccounts(
    userId: string,
  ): Promise<{ accounts: LinkedAccountView[] }> {
    await this.requireActiveVerifiedUser(userId);
    const accounts = await this.oauthAccountService.listForUser(userId);
    return { accounts };
  }

  async startOAuthLink(
    userId: string,
    provider: OAuthProvider,
    dto: OAuthReauthenticateDto,
    reply: FastifyReply,
  ): Promise<{ authorizationUrl: string; expiresAt: Date }> {
    if (provider !== OAuthProvider.GOOGLE || !this.googleOidc.isConfigured()) {
      throw AppException.notFound(ErrorCode.RESOURCE_NOT_FOUND);
    }

    const user = await this.requireActiveVerifiedUser(userId);
    const existingLink = await this.oauthAccountRepo.findByUserAndProvider(
      userId,
      provider,
    );
    if (existingLink) {
      this.authAudit.emitPostTx({
        eventType: AuthAuditEventType.OAUTH_LINK_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId,
        failureReason: 'already_linked',
        metadata: { provider },
      });
      throw AppException.conflict(
        ErrorCode.AUTH_OAUTH_ALREADY_LINKED,
        'error.oauth.alreadyLinked',
      );
    }

    await this.verifyPasswordOrThrow(userId, dto.password, 'oauth_link');

    if (user.twoFactorEnabled) {
      assertSecondFactorPresent(dto);
      await this.transactions.runInTransaction(async (entityManager) => {
        await this.sessionsService.lockUserSessions(userId, entityManager);
        const lockedUser = await this.userRepo.findOne(
          { where: { id: userId } },
          entityManager,
        );
        if (
          !lockedUser ||
          lockedUser.status !== UserStatus.ACTIVE ||
          !lockedUser.emailVerifiedAt
        ) {
          throw this.invalidCredentials();
        }
        const lockedExisting =
          await this.oauthAccountRepo.findByUserAndProvider(
            userId,
            provider,
            entityManager,
          );
        if (lockedExisting) {
          this.authAudit.emitPostTx(
            {
              eventType: AuthAuditEventType.OAUTH_LINK_FAILED,
              outcome: AuthAuditOutcome.FAILURE,
              severity: AuthAuditSeverity.WARN,
              userId,
              failureReason: 'already_linked',
              metadata: { provider },
            },
            entityManager,
          );
          throw AppException.conflict(
            ErrorCode.AUTH_OAUTH_ALREADY_LINKED,
            'error.oauth.alreadyLinked',
          );
        }
        if (lockedUser.twoFactorEnabled) {
          await verifySecondFactorStepUp(
            this.totpService,
            userId,
            dto,
            entityManager,
          );
        }
      });
    }

    const { authorizationUrl, state, codeVerifier, nonce } =
      await this.googleOidc.buildAuthorizationUrl();
    const { browserBinding, expiresAt } = await this.oauthState.createTxState({
      provider,
      mode: 'link',
      userId,
      state,
      codeVerifier,
      nonce,
    });

    this.cookieService.setOAuthTxCookie(reply, browserBinding);
    return { authorizationUrl, expiresAt };
  }

  async unlinkOAuthAccount(
    user: AuthenticatedUser,
    provider: OAuthProvider,
    dto: OAuthReauthenticateDto,
  ): Promise<void> {
    const preUser = await this.requireActiveVerifiedUser(user.userId);
    const existingLink = await this.oauthAccountRepo.findByUserAndProvider(
      user.userId,
      provider,
    );
    if (!existingLink) {
      throw AppException.notFound(ErrorCode.RESOURCE_NOT_FOUND);
    }

    const [hasPassword, linkedCount] = await Promise.all([
      this.userCredentialRepo.existsForUser(user.userId),
      this.oauthAccountRepo.countForUser(user.userId),
    ]);
    if (!hasPassword && linkedCount <= 1) {
      this.authAudit.emitPostTx({
        eventType: AuthAuditEventType.OAUTH_UNLINK_BLOCKED,
        outcome: AuthAuditOutcome.DENIED,
        severity: AuthAuditSeverity.WARN,
        userId: user.userId,
        sessionId: user.sessionId,
        failureReason: 'last_auth_method',
        metadata: { provider },
      });
      throw AppException.conflict(
        ErrorCode.AUTH_OAUTH_LAST_AUTH_METHOD,
        'error.oauth.lastAuthMethod',
      );
    }

    await this.verifyPasswordOrThrow(user.userId, dto.password, 'oauth_unlink');

    if (preUser.twoFactorEnabled) {
      assertSecondFactorPresent(dto);
    }

    const { email, displayName, locale, revokedSessionIds } =
      await this.transactions.runInTransaction(async (entityManager) => {
        await this.sessionsService.lockUserSessions(user.userId, entityManager);
        const lockedUser = await this.userRepo.findOne(
          { where: { id: user.userId } },
          entityManager,
        );
        if (
          !lockedUser ||
          lockedUser.status !== UserStatus.ACTIVE ||
          !lockedUser.emailVerifiedAt
        ) {
          throw this.invalidCredentials();
        }

        const lockedLink = await this.oauthAccountRepo.findByUserAndProvider(
          user.userId,
          provider,
          entityManager,
        );
        if (!lockedLink) {
          throw AppException.notFound(ErrorCode.RESOURCE_NOT_FOUND);
        }

        const lockedHasPassword = await this.userCredentialRepo.existsForUser(
          user.userId,
          entityManager,
        );
        const lockedLinkedCount = await this.oauthAccountRepo.countForUser(
          user.userId,
          entityManager,
        );
        if (!lockedHasPassword && lockedLinkedCount <= 1) {
          this.authAudit.emitPostTx(
            {
              eventType: AuthAuditEventType.OAUTH_UNLINK_BLOCKED,
              outcome: AuthAuditOutcome.DENIED,
              severity: AuthAuditSeverity.WARN,
              userId: user.userId,
              sessionId: user.sessionId,
              failureReason: 'last_auth_method',
              metadata: { provider },
            },
            entityManager,
          );
          throw AppException.conflict(
            ErrorCode.AUTH_OAUTH_LAST_AUTH_METHOD,
            'error.oauth.lastAuthMethod',
          );
        }

        if (lockedUser.twoFactorEnabled) {
          await verifySecondFactorStepUp(
            this.totpService,
            user.userId,
            dto,
            entityManager,
          );
        }

        const deleted = await this.oauthAccountService.unlinkAccount(
          user.userId,
          provider,
          entityManager,
        );
        if (!deleted) {
          throw AppException.notFound(ErrorCode.RESOURCE_NOT_FOUND);
        }

        const revoked =
          await this.sessionsService.revokeUserSessionsInTransaction(
            user.userId,
            SessionRevokeReason.OAUTH_UNLINKED,
            entityManager,
            user.sessionId,
          );
        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.OAUTH_UNLINKED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.WARN,
            userId: user.userId,
            sessionId: user.sessionId,
            metadata: {
              provider,
              revokedSessionCount: revoked.length,
            },
          },
          entityManager,
        );

        return {
          email: lockedUser.email,
          displayName: lockedUser.displayName,
          locale: lockedUser.locale,
          revokedSessionIds: revoked,
        };
      });

    await this.sessionsService.writeRevocationState(revokedSessionIds);
    await this.enqueueOAuthNoticeSafe(
      user.userId,
      email,
      displayName,
      provider,
      locale as SupportedLanguage,
      'unlinked',
    );
  }

  private async enqueueOAuthNoticeSafe(
    userId: string,
    email: string,
    displayName: string | null,
    provider: OAuthProvider,
    lang: SupportedLanguage,
    variant: 'linked' | 'unlinked',
  ): Promise<void> {
    try {
      await this.mailProducer.enqueueOAuthNotice({
        email,
        userName: displayName ?? undefined,
        provider: OAUTH_PROVIDER_DISPLAY_NAMES[provider],
        variant,
        lang,
      });
    } catch (error) {
      this.logger.securityEvent(
        'users.oauth_notice_failed',
        {
          actorId: userId,
          provider,
          variant,
          recipientHash: hashMailRecipient(email),
          reason: error instanceof Error ? error.name : 'unknown',
        },
        'error',
      );
    }
  }

  private async enqueueTwoFactorNoticeSafe(
    userId: string,
    email: string,
    displayName: string | null,
    lang: SupportedLanguage,
    variant: TwoFactorNoticeVariant,
  ): Promise<void> {
    try {
      await this.mailProducer.enqueueTwoFactorNotice({
        email,
        userName: displayName ?? undefined,
        variant,
        lang,
      });
    } catch (error) {
      this.logger.securityEvent(
        'users.two_factor_notice_failed',
        {
          actorId: userId,
          variant,
          recipientHash: hashMailRecipient(email),
          reason: error instanceof Error ? error.name : 'unknown',
        },
        'error',
      );
    }
  }

  private async commitEmailChange(
    userId: string,
    currentSessionId: string,
    nextEmail: string,
  ): Promise<{
    previousEmail: string;
    displayName: string | null;
    locale: string;
    revokedSessionIds: string[];
  }> {
    try {
      return await this.transactions.runInTransaction(async (entityManager) => {
        await this.sessionsService.lockUserSessions(userId, entityManager);
        const lockedUser = await this.userRepo.findOne(
          { where: { id: userId } },
          entityManager,
        );
        if (
          !lockedUser ||
          lockedUser.status !== UserStatus.ACTIVE ||
          !lockedUser.emailVerifiedAt
        ) {
          throw this.invalidCredentials();
        }

        const previousEmail = lockedUser.email;
        await this.userRepo.update(
          { id: userId, status: UserStatus.ACTIVE },
          { email: nextEmail, emailVerifiedAt: new Date() },
          entityManager,
        );

        const revokedSessionIds =
          await this.sessionsService.revokeUserSessionsInTransaction(
            userId,
            SessionRevokeReason.EMAIL_CHANGED,
            entityManager,
            currentSessionId,
          );
        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.EMAIL_CHANGED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.WARN,
            userId,
            sessionId: currentSessionId,
            metadata: { revokedSessionCount: revokedSessionIds.length },
          },
          entityManager,
        );

        return {
          previousEmail,
          displayName: lockedUser.displayName,
          locale: lockedUser.locale,
          revokedSessionIds,
        };
      });
    } catch (error) {
      if (this.isDuplicateEmailError(error)) {
        throw AppException.conflict(ErrorCode.AUTH_EMAIL_ALREADY_EXISTS);
      }
      throw error;
    }
  }

  private async enqueueEmailChangedNotices(
    userId: string,
    previousEmail: string,
    nextEmail: string,
    displayName: string | null,
    lang: SupportedLanguage,
  ): Promise<void> {
    const notices = [
      { email: previousEmail, variant: 'old' as const },
      { email: nextEmail, variant: 'new' as const },
    ];

    for (const notice of notices) {
      try {
        await this.mailProducer.enqueueEmailChangedNotice({
          email: notice.email,
          userName: displayName ?? undefined,
          variant: notice.variant,
          lang,
        });
      } catch (error) {
        this.logger.securityEvent(
          'users.email_changed_notice_failed',
          {
            actorId: userId,
            variant: notice.variant,
            recipientHash: hashMailRecipient(notice.email),
            reason: error instanceof Error ? error.name : 'unknown',
          },
          'error',
        );
      }
    }
  }

  private async requireActiveVerifiedUser(userId: string) {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user || user.status !== UserStatus.ACTIVE || !user.emailVerifiedAt) {
      throw this.invalidCredentials();
    }
    return user;
  }

  private async verifyPasswordOrThrow(
    userId: string,
    password: string,
    flow: StepUpFlow,
  ): Promise<void> {
    const credential = await this.credentialVerification.verifyPassword(
      userId,
      password,
      flow,
    );
    if (!credential) {
      throw this.invalidCredentials();
    }
  }

  private async claimState(
    stateSegment: string,
    claimSegment: string,
  ): Promise<{ claimId: string } | null> {
    const claimId = randomUUID();
    const stateKey = this.cache.buildKey(stateSegment, REDIS_PREFIXES.AUTH);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    const claimed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.claim,
      [stateKey, claimKey],
      [claimId],
    );
    return claimed === 1 ? { claimId } : null;
  }

  private releaseState(claimSegment: string, claimId: string): Promise<number> {
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    return this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.release,
      [claimKey],
      [claimId],
    );
  }

  private async consumeState(
    stateSegment: string,
    claimSegment: string,
    claimId: string,
  ): Promise<boolean> {
    const stateKey = this.cache.buildKey(stateSegment, REDIS_PREFIXES.AUTH);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    const consumed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.consume,
      [stateKey, claimKey],
      [claimId],
    );
    return consumed === 1;
  }

  private emailChangeSegments(userId: string): [string, string] {
    const digest = this.redisKeyHasher.digest(HashPurpose.EMAIL_CHANGE, userId);
    return [`{${digest}}:email-change-state`, `{${digest}}:email-change-claim`];
  }

  private scopeId(userId: string, operationId: string): string {
    return `${userId}:${operationId}`;
  }

  private isValidEmailChangeState(
    value: unknown,
  ): value is EmailChangePendingState {
    if (typeof value !== 'object' || value === null) return false;
    const state = value as Partial<EmailChangePendingState>;
    return (
      typeof state.pendingEmail === 'string' &&
      state.pendingEmail.length > 0 &&
      typeof state.operationId === 'string' &&
      state.operationId.length > 0 &&
      typeof state.issuedAt === 'string' &&
      Number.isFinite(Date.parse(state.issuedAt))
    );
  }

  private isDuplicateEmailError(error: unknown): boolean {
    if (!(error instanceof QueryFailedError)) return false;
    const driverError = error.driverError as {
      code?: string;
      constraint?: string;
    };
    return (
      driverError.code === '23505' &&
      driverError.constraint === 'users_email_uq'
    );
  }

  private invalidCode(): AppException {
    return AppException.unauthorized(
      ErrorCode.AUTH_CODE_INVALID,
      'error.unauthorized',
    );
  }

  private invalidCredentials(): AppException {
    return AppException.unauthorized(
      ErrorCode.AUTH_INVALID_CREDENTIALS,
      'error.unauthorized',
    );
  }

  private get otpExpirationTime(): number {
    return this.config.getOrThrow('OTP_EXPIRATION_TIME', { infer: true });
  }
}
