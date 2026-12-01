import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import type { EnvConfig } from '@config/env.schema.js';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import type { PasswordResetMailPayload } from '@infrastructure/mail/types/mail.types.js';
import { hashMailRecipient } from '@infrastructure/mail/utils/mail-recipient-hash.util.js';
import { PasswordResetTokenRepository } from '@modules/iam/credentials/repositories/password-reset-token.repository.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { CredentialVerificationService } from '@modules/iam/credentials/services/credential-verification.service.js';
import type { ChangePasswordDto } from '@modules/iam/auth/dtos/change-password.dto.js';

import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import {
  assertSecondFactorPresent,
  verifySecondFactorStepUp,
} from '@modules/iam/totp/helpers/second-factor-step-up.helper.js';
import { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { UsersService } from '@modules/iam/users/users.service.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditService } from '@modules/iam/auth-audit/services/auth-audit.service.js';
import type { MailDispatchSlot } from '@modules/iam/otp/interfaces/otp.interface.js';
import { OtpService } from '@modules/iam/otp/otp.service.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { ConfirmPasswordResetDto } from '../dtos/password-reset.dto.js';
import type { ResetTokenParts } from '../interfaces/password-reset.interface.js';

const PASSWORD_RESET_MIN_RESPONSE_MS = 200;
const RESET_TOKEN_SECRET_BYTES = 32;
const RESET_TOKEN_SECRET_LENGTH = 43;
const RESET_TOKEN_LOCATOR_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESET_TOKEN_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;


@Injectable()
export class PasswordManagementService {
  constructor(
    private readonly usersService: UsersService,
    private readonly resetTokens: PasswordResetTokenRepository,
    private readonly credentials: UserCredentialRepository,
    private readonly credentialVerification: CredentialVerificationService,
    private readonly hashing: HashingService,
    private readonly pepper: PepperService,
    private readonly transactions: TransactionService,
    private readonly sessions: SessionsService,
    private readonly mailProducer: MailProducer,
    private readonly totpService: TotpService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly logger: AppLogger,
    private readonly authAudit: AuthAuditService,
    private readonly otpService: OtpService,
  ) {}

  async requestPasswordReset(email: string): Promise<{ accepted: true }> {
    const startedAt = performance.now();
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const user =
        await this.usersService.findByNormalizedEmail(normalizedEmail);
      let payload: PasswordResetMailPayload = { type: 'noop' };
      let tokenLocator: string | undefined;
      let mailSlot: MailDispatchSlot | null = null;

      if (user && user.status === UserStatus.ACTIVE && user.emailVerifiedAt) {
        mailSlot = await this.otpService.acquireMailSlot(
          normalizedEmail,
          'password-reset',
        );
      }

      if (
        user &&
        user.status === UserStatus.ACTIVE &&
        user.emailVerifiedAt &&
        mailSlot
      ) {
        const locator = randomUUID();
        const secret = randomBytes(RESET_TOKEN_SECRET_BYTES).toString(
          'base64url',
        );
        const tokenHash = this.pepper.hash(HashPurpose.RESET_TOKEN, secret);
        const now = new Date();
        const resetPath = this.config.getOrThrow('PASSWORD_RESET_PATH', {
          infer: true,
        });
        const expiresAt = new Date(
          now.getTime() +
            this.config.getOrThrow('PASSWORD_RESET_TTL_SECONDS', {
              infer: true,
            }) *
              1000,
        );
        await this.transactions.runInTransaction(async (entityManager) => {
          await this.sessions.lockUserSessions(user.id, entityManager);
          await this.resetTokens.invalidateUnusedForUser(
            user.id,
            now,
            entityManager,
          );
          await this.resetTokens.save(
            {
              id: locator,
              userId: user.id,
              tokenHash: tokenHash.hash,
              pepperVersion: tokenHash.version,
              expiresAt,
              usedAt: null,
              requestedIp: null,
              redirectPath: resetPath,
            },
            entityManager,
          );
        });

        const appUrl = new URL(
          this.config.getOrThrow('APP_URL', { infer: true }),
        );
        if (!['http:', 'https:'].includes(appUrl.protocol)) {
          throw new Error('APP_URL must use HTTP or HTTPS');
        }
        const resetUrl = new URL(resetPath, appUrl);
        resetUrl.searchParams.set('token', `${locator}.${secret}`);
        payload = {
          type: 'send',
          email: user.email,
          ...(user.displayName ? { userName: user.displayName } : {}),
          resetUrl: resetUrl.toString(),
          lang: user.locale as SupportedLanguage,
        };
        tokenLocator = locator;
      }

      try {
        await this.mailProducer.enqueuePasswordResetEmail(payload);
      } catch (error) {
        if (mailSlot) {
          await this.otpService
            .releaseMailSlot(mailSlot)
            .catch(() => undefined);
        }
        if (tokenLocator) {
          try {
            await this.resetTokens.invalidateIfUnused(tokenLocator, new Date());
          } catch (cleanupError) {
            this.logger.securityEvent(
              'auth.password_reset_cleanup_failed',
              {
                reason:
                  cleanupError instanceof Error ? cleanupError.name : 'unknown',
              },
              'error',
            );
          }
        }
        this.logger.securityEvent(
          'auth.password_reset_mail_failed',
          {
            recipientHash: hashMailRecipient(normalizedEmail),
            reason: error instanceof Error ? error.name : 'unknown',
          },
          'error',
        );
        throw AppException.serviceUnavailable();
      }

      this.authAudit.emitPostTx({
        eventType: AuthAuditEventType.PASSWORD_RESET_REQUESTED,
        outcome: AuthAuditOutcome.SUCCESS,
        severity: AuthAuditSeverity.INFO,
        userId: user?.id ?? null,
        identifier: normalizedEmail,
        metadata: { userFound: Boolean(tokenLocator) },
      });

      return { accepted: true };
    } finally {
      const remainingMs =
        PASSWORD_RESET_MIN_RESPONSE_MS - (performance.now() - startedAt);
      if (remainingMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, remainingMs));
      }
    }
  }

  async validatePasswordReset(token: string): Promise<{ valid: true }> {
    const parts = this.parseToken(token);
    await this.findValidToken(parts);
    return { valid: true };
  }

  async confirmPasswordReset(
    dto: ConfirmPasswordResetDto,
  ): Promise<{ changed: true }> {
    const parts = this.parseToken(dto.token);
    const initialToken = await this.findValidToken(parts);
    const nextPassword = await this.hashing.hash(dto.newPassword);

    const sessionIds = await this.transactions.runInTransaction(
      async (entityManager) => {
        await this.sessions.lockUserSessions(
          initialToken.userId,
          entityManager,
        );
        const token = await this.resetTokens.lockByLocator(
          parts.locator,
          entityManager,
        );
        if (
          !this.isValidToken(token, parts.secret) ||
          token.userId !== initialToken.userId
        ) {
          throw this.invalidResetToken();
        }

        const consumed = await this.resetTokens.consumeIfActive(
          token.id,
          new Date(),
          entityManager,
        );
        if (!consumed) throw this.invalidResetToken();

        const lockedUser = await this.usersService.findUserById(
          token.userId,
          entityManager,
        );
        if (
          !lockedUser ||
          lockedUser.status !== UserStatus.ACTIVE ||
          !lockedUser.emailVerifiedAt
        ) {
          throw this.invalidResetToken();
        }

        const credential = await this.credentials.findByUserIdForUpdate(
          token.userId,
          entityManager,
        );
        if (!credential) {
          await this.credentials.createCredential(
            {
              userId: token.userId,
              passwordHash: nextPassword.hash,
              pepperVersion: nextPassword.pepperVersion,
            },
            entityManager,
          );
        } else {
          const updated = await this.credentials.updatePasswordHash(
            token.userId,
            credential.passwordHash,
            nextPassword.hash,
            nextPassword.pepperVersion,
            entityManager,
          );
          if (!updated) throw this.invalidResetToken();
        }

        const revoked = await this.sessions.revokeUserSessionsInTransaction(
          token.userId,
          SessionRevokeReason.PASSWORD_RESET,
          entityManager,
        );
        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.PASSWORD_RESET_CONFIRMED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.WARN,
            userId: token.userId,
            metadata: {
              initialCredentialCreated: !credential,
              revokedSessionCount: revoked.length,
            },
          },
          entityManager,
        );
        return revoked;
      },
    );
    await this.sessions.writeRevocationState(sessionIds);
    return { changed: true };
  }

  async changePassword(
    user: AuthenticatedUser,
    dto: ChangePasswordDto,
  ): Promise<{ changed: true }> {
    const verifiedCredential = await this.credentialVerification.verifyPassword(
      user.userId,
      dto.currentPassword,
      'change_password',
    );
    if (!verifiedCredential) throw this.invalidCredentials();

    const preUser = await this.usersService.findUserById(user.userId);
    if (
      !preUser ||
      preUser.status !== UserStatus.ACTIVE ||
      !preUser.emailVerifiedAt
    ) {
      throw this.invalidCredentials();
    }
    if (preUser.twoFactorEnabled) {
      assertSecondFactorPresent(dto);
    }

    const nextPassword = await this.hashing.hash(dto.newPassword);
    const sessionIds = await this.transactions.runInTransaction(
      async (entityManager) => {
        await this.sessions.lockUserSessions(user.userId, entityManager);
        const lockedUser = await this.usersService.findUserById(
          user.userId,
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
            user.userId,
            dto,
            entityManager,
          );
        }

        const currentCredential = await this.credentials.findByUserIdForUpdate(
          user.userId,
          entityManager,
        );
        if (
          !currentCredential ||
          currentCredential.passwordHash !== verifiedCredential.passwordHash
        ) {
          throw this.invalidCredentials();
        }

        const updated = await this.credentials.updatePasswordHash(
          user.userId,
          currentCredential.passwordHash,
          nextPassword.hash,
          nextPassword.pepperVersion,
          entityManager,
        );
        if (!updated) throw this.invalidCredentials();

        const revoked = await this.sessions.revokeUserSessionsInTransaction(
          user.userId,
          SessionRevokeReason.PASSWORD_CHANGE,
          entityManager,
          user.sessionId,
        );
        const stepUpMethod = !lockedUser.twoFactorEnabled
          ? 'none'
          : dto.recoveryCode
            ? 'recovery_code'
            : 'totp';
        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.PASSWORD_CHANGED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.WARN,
            userId: user.userId,
            sessionId: user.sessionId,
            metadata: {
              stepUpMethod,
              revokedSessionCount: revoked.length,
            },
          },
          entityManager,
        );
        return revoked;
      },
    );
    await this.sessions.writeRevocationState(sessionIds);
    return { changed: true };
  }

  private async findValidToken(
    parts: ResetTokenParts,
  ): Promise<
    NonNullable<
      Awaited<ReturnType<PasswordResetTokenRepository['findByLocator']>>
    >
  > {
    const token = await this.resetTokens.findByLocator(parts.locator);
    if (!this.isValidToken(token, parts.secret)) {
      throw this.invalidResetToken();
    }
    return token;
  }

  private isValidToken(
    token: Awaited<ReturnType<PasswordResetTokenRepository['findByLocator']>>,
    secret: string,
  ): token is NonNullable<typeof token> {
    return (
      token !== null &&
      token.usedAt === null &&
      token.expiresAt.getTime() > Date.now() &&
      this.pepper.verify(
        HashPurpose.RESET_TOKEN,
        secret,
        token.tokenHash,
        token.pepperVersion,
      )
    );
  }

  private parseToken(token: string): ResetTokenParts {
    if (token.length > 128) throw this.invalidResetToken();
    const separator = token.indexOf('.');
    if (separator <= 0 || separator !== token.lastIndexOf('.')) {
      throw this.invalidResetToken();
    }

    const locator = token.slice(0, separator);
    const secret = token.slice(separator + 1);
    if (
      !RESET_TOKEN_LOCATOR_PATTERN.test(locator) ||
      secret.length !== RESET_TOKEN_SECRET_LENGTH ||
      !RESET_TOKEN_SECRET_PATTERN.test(secret)
    ) {
      throw this.invalidResetToken();
    }
    return { locator, secret };
  }

  private invalidResetToken(): AppException {
    return AppException.unauthorized(ErrorCode.AUTH_RESET_TOKEN_INVALID);
  }

  private invalidCredentials(): AppException {
    return AppException.unauthorized(
      ErrorCode.AUTH_INVALID_CREDENTIALS,
      'error.unauthorized',
    );
  }
}
