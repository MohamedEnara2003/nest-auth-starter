import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import type { EnvConfig } from '@config/env.schema.js';
import type { SupportedLanguage } from '@common/types/i18n.type.js';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import { hashMailRecipient } from '@infrastructure/mail/utils/mail-recipient-hash.util.js';
import { AuthSessionIssuer } from '@modules/iam/auth/services/auth-session-issuer.service.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { LoginAttemptService } from '@modules/iam/auth/services/login-attempt.service.js';
import { LoginChallengeService } from '@modules/iam/auth/services/login-challenge.service.js';
import type {
  VerifyLoginDto,
  VerifyLoginRecoveryDto,
} from '@modules/iam/auth/dtos/login-challenge.dto.js';
import { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { UsersService } from '@modules/iam/users/users.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditService } from '@modules/iam/auth-audit/services/auth-audit.service.js';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyReply } from 'fastify';
import { randomBytes, createHash } from 'node:crypto';
import { LoginDto } from '../dtos/login.dto.js';
import type { SessionTokenResult } from '../interfaces/auth-session.interface.js';
import type {
  LoginChallengeResult,
  LoginResult,
} from '../interfaces/login.interface.js';

const MAX_LOGIN_PASSWORD_LENGTH = 256;

@Injectable()
export class LoginService implements OnModuleInit {
  private dummyPasswordHash: string | null = null;

  constructor(
    private readonly usersService: UsersService,
    private readonly userCredentialRepo: UserCredentialRepository,
    private readonly hashingService: HashingService,
    private readonly pepperService: PepperService,
    private readonly loginAttempts: LoginAttemptService,
    private readonly logger: AppLogger,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly transactionService: TransactionService,
    private readonly sessionsService: SessionsService,
    private readonly authSessionIssuer: AuthSessionIssuer,
    private readonly loginChallenges: LoginChallengeService,
    private readonly totpService: TotpService,
    private readonly mailProducer: MailProducer,
    private readonly authAudit: AuthAuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    const { hash } = await this.hashingService.hash(
      randomBytes(32).toString('base64url'),
    );
    this.dummyPasswordHash = hash;
  }

  async login(
    dto: LoginDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<LoginResult> {
    const email = dto.email.trim().toLowerCase();
    if (dto.password.length > MAX_LOGIN_PASSWORD_LENGTH) {
      this.authAudit.emitPostTx({
        eventType: AuthAuditEventType.LOGIN_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        identifier: email,
        failureReason: 'password_too_long',
        ipAddress: deviceInfo.ipAddress,
        userAgent: deviceInfo.userAgent,
        deviceId: deviceInfo.deviceId,
      });
      throw this.invalidLogin();
    }

    const locked = await this.loginAttempts.isLocked(email);
    const user = await this.usersService.findByNormalizedEmail(email);
    const credential = user
      ? await this.userCredentialRepo.findByUserId(user.id)
      : null;

    if (locked.locked) {
      await this.verifyDummyPassword(dto.password);
      this.authAudit.emitPostTx({
        eventType: AuthAuditEventType.LOGIN_LOCKED,
        outcome: AuthAuditOutcome.DENIED,
        severity: AuthAuditSeverity.WARN,
        userId: user?.id ?? null,
        identifier: email,
        failureReason: 'identifier_locked',
        metadata: {
          lockRemainingMs: locked.lockRemainingMs,
          attemptCount: locked.failures,
        },
        ipAddress: deviceInfo.ipAddress,
        userAgent: deviceInfo.userAgent,
        deviceId: deviceInfo.deviceId,
      });
      throw this.invalidLogin();
    }

    const verification =
      user && credential
        ? await this.hashingService.verifyCredential(dto.password, credential)
        : {
            valid: await this.verifyDummyPassword(dto.password),
            needsRehash: false,
          };

    if (!user || !credential || !verification.valid) {
      const failure = await this.loginAttempts.recordFailure(email);
      if (failure.locked) {
        this.authAudit.emitPostTx({
          eventType: AuthAuditEventType.LOGIN_LOCKED,
          outcome: AuthAuditOutcome.DENIED,
          severity: AuthAuditSeverity.WARN,
          userId: user?.id ?? null,
          identifier: email,
          failureReason: 'lockout_threshold_reached',
          metadata: {
            lockRemainingMs: failure.lockRemainingMs,
            attemptCount: failure.failures,
          },
          ipAddress: deviceInfo.ipAddress,
          userAgent: deviceInfo.userAgent,
          deviceId: deviceInfo.deviceId,
        });
      }
      this.authAudit.emitPostTx({
        eventType: AuthAuditEventType.LOGIN_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId: user?.id ?? null,
        identifier: email,
        failureReason: !user
          ? 'unknown_identifier'
          : !credential
            ? 'missing_credential'
            : 'invalid_password',
        ipAddress: deviceInfo.ipAddress,
        userAgent: deviceInfo.userAgent,
        deviceId: deviceInfo.deviceId,
      });
      throw this.invalidLogin();
    }

    if (user.status !== UserStatus.ACTIVE || !user.emailVerifiedAt) {
      this.authAudit.emitPostTx({
        eventType: AuthAuditEventType.LOGIN_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId: user.id,
        identifier: email,
        failureReason:
          user.status !== UserStatus.ACTIVE
            ? 'inactive_user'
            : 'email_unverified',
        ipAddress: deviceInfo.ipAddress,
        userAgent: deviceInfo.userAgent,
        deviceId: deviceInfo.deviceId,
      });
      throw this.invalidLogin();
    }

    if (verification.needsRehash) {
      await this.rehashPassword(
        credential.userId,
        credential.passwordHash,
        dto.password,
      );
    }

    if (user.twoFactorEnabled) {
      const hasCredential = await this.totpService.hasActiveCredential(user.id);
      if (!hasCredential) {
        this.authAudit.emitPostTx({
          eventType: AuthAuditEventType.TOTP_CREDENTIAL_MISSING,
          outcome: AuthAuditOutcome.FAILURE,
          severity: AuthAuditSeverity.CRITICAL,
          userId: user.id,
          metadata: { flow: 'password' },
          ipAddress: deviceInfo.ipAddress,
          userAgent: deviceInfo.userAgent,
          deviceId: deviceInfo.deviceId,
        });
        // Password was valid: do NOT increment LoginAttemptService counters
        throw this.invalidLogin();
      }
      return this.startLoginChallenge(user.id, deviceInfo);
    }

    return this.issueLoginSession(user.id, email, deviceInfo, reply);
  }

  async verifyLogin(
    dto: VerifyLoginDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<SessionTokenResult> {
    return this.completeChallengeLogin(
      dto.challengeId,
      deviceInfo,
      reply,
      async (userId, entityManager) => {
        await this.totpService.verifyUserTotp(userId, dto.code, entityManager);
        return undefined;
      },
    );
  }

  async verifyLoginRecovery(
    dto: VerifyLoginRecoveryDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<SessionTokenResult> {
    return this.completeChallengeLogin(
      dto.challengeId,
      deviceInfo,
      reply,
      async (userId, entityManager) =>
        this.totpService.consumeRecoveryCode(
          userId,
          dto.recoveryCode,
          entityManager,
        ),
    );
  }

  private async startLoginChallenge(
    userId: string,
    deviceInfo: IDeviceInfo,
  ): Promise<LoginChallengeResult> {
    const challenge = await this.loginChallenges.create(
      userId,
      this.userAgentHash(deviceInfo.userAgent),
    );
    this.authAudit.emitPostTx({
      eventType: AuthAuditEventType.LOGIN_CHALLENGE_ISSUED,
      outcome: AuthAuditOutcome.SUCCESS,
      severity: AuthAuditSeverity.INFO,
      userId,
      metadata: { primaryMethod: 'password' },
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

  private async completeChallengeLogin(
    challengeId: string,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
    verifySecondFactorInTx: (
      userId: string,
      entityManager: import('typeorm').EntityManager,
    ) => Promise<number | undefined>,
  ): Promise<SessionTokenResult> {
    const challenge = await this.loginChallenges.claim(challengeId);
    if (!challenge) throw this.invalidChallenge();

    const maxActiveSessions = this.config.getOrThrow('MAX_ACTIVE_SESSIONS', {
      infer: true,
    });
    let consumed = false;

    try {
      if (
        challenge.state.userAgentHash !==
        this.userAgentHash(deviceInfo.userAgent)
      ) {
        throw this.invalidChallenge();
      }

      const preUser = await this.usersService.findUserById(
        challenge.state.userId,
      );
      if (
        !preUser ||
        preUser.status !== UserStatus.ACTIVE ||
        !preUser.emailVerifiedAt ||
        !preUser.twoFactorEnabled
      ) {
        throw this.invalidLogin();
      }

      if (!(await this.totpService.hasActiveCredential(preUser.id))) {
        this.authAudit.emitPostTx({
          eventType: AuthAuditEventType.TOTP_CREDENTIAL_MISSING,
          outcome: AuthAuditOutcome.FAILURE,
          severity: AuthAuditSeverity.CRITICAL,
          userId: preUser.id,
          metadata: { flow: 'challenge' },
          ipAddress: deviceInfo.ipAddress,
          userAgent: deviceInfo.userAgent,
          deviceId: deviceInfo.deviceId,
        });
        throw this.invalidLogin();
      }

      const { session, user, evictedSessionIds, remainingCodesCount } =
        await this.transactionService.runInTransaction(async (entityManager) => {
          await this.sessionsService.lockUserSessions(preUser.id, entityManager);
          const lockedUser = await this.usersService.findUserById(
            preUser.id,
            entityManager,
          );
          if (
            !lockedUser ||
            lockedUser.status !== UserStatus.ACTIVE ||
            !lockedUser.emailVerifiedAt ||
            !lockedUser.twoFactorEnabled
          ) {
            throw this.invalidLogin();
          }
          if (!(await this.totpService.hasActiveCredential(lockedUser.id, entityManager))) {
            this.authAudit.emitPostTx(
              {
                eventType: AuthAuditEventType.TOTP_CREDENTIAL_MISSING,
                outcome: AuthAuditOutcome.FAILURE,
                severity: AuthAuditSeverity.CRITICAL,
                userId: lockedUser.id,
                metadata: { flow: 'challenge' },
                ipAddress: deviceInfo.ipAddress,
                userAgent: deviceInfo.userAgent,
                deviceId: deviceInfo.deviceId,
              },
              entityManager,
            );
            throw this.invalidLogin();
          }

          const remaining = await verifySecondFactorInTx(
            lockedUser.id,
            entityManager,
          );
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

          if (remaining !== undefined) {
            await this.authAudit.recordInTransaction(
              {
                eventType: AuthAuditEventType.LOGIN_RECOVERY_VERIFIED,
                outcome: AuthAuditOutcome.SUCCESS,
                severity: AuthAuditSeverity.WARN,
                userId: lockedUser.id,
                sessionId: created.sessionId,
                metadata: {
                  method: 'recovery_code',
                  remainingCodesCount: remaining,
                  evictedSessionCount: evicted.length,
                },
                ipAddress: deviceInfo.ipAddress,
                userAgent: deviceInfo.userAgent,
                deviceId: deviceInfo.deviceId,
              },
              entityManager,
            );
          } else {
            await this.authAudit.recordInTransaction(
              {
                eventType: AuthAuditEventType.LOGIN_2FA_VERIFIED,
                outcome: AuthAuditOutcome.SUCCESS,
                severity: AuthAuditSeverity.INFO,
                userId: lockedUser.id,
                sessionId: created.sessionId,
                metadata: {
                  method: 'totp',
                  evictedSessionCount: evicted.length,
                },
                ipAddress: deviceInfo.ipAddress,
                userAgent: deviceInfo.userAgent,
                deviceId: deviceInfo.deviceId,
              },
              entityManager,
            );
          }

          return {
            session: created,
            user: lockedUser,
            evictedSessionIds: evicted,
            remainingCodesCount: remaining,
          };
        });

      let response: SessionTokenResult;
      try {
        response = await this.authSessionIssuer.finalize(session, reply, {
          beforeActivation: async () => {
            const didConsume = await this.loginChallenges.consume(
              challengeId,
              challenge.claimId,
            );
            if (!didConsume) throw this.invalidChallenge();
            consumed = true;
          },
          afterActivation: async () => {
            await this.loginAttempts.reset(user.email);
            for (const evictedId of evictedSessionIds) {
              await this.sessionsService.revokeSession(
                evictedId,
                SessionRevokeReason.MAX_SESSIONS_EXCEEDED,
                user.id,
              );
            }
          },
        });
      } catch (error) {
        this.authAudit.emitPostTx({
          eventType: AuthAuditEventType.LOGIN_FAILED,
          outcome: AuthAuditOutcome.FAILURE,
          severity: AuthAuditSeverity.WARN,
          userId: user.id,
          failureReason: 'activation_failed',
          metadata: { compensatedSessionId: session.sessionId },
          ipAddress: deviceInfo.ipAddress,
          userAgent: deviceInfo.userAgent,
          deviceId: deviceInfo.deviceId,
        });
        throw error;
      }

      if (remainingCodesCount !== undefined) {
        await this.enqueueRecoveryNoticeSafe(
          user.id,
          user.email,
          user.displayName,
          user.locale as SupportedLanguage,
          remainingCodesCount,
        );
      }

      return response;
    } finally {
      if (!consumed) {
        await this.loginChallenges
          .release(challengeId, challenge.claimId)
          .catch((err: unknown) => {
            this.logger.warn('Failed to release login challenge claim', {
              reason: err instanceof Error ? err.name : 'unknown',
            });
          });
      }
    }
  }

  private async enqueueRecoveryNoticeSafe(
    userId: string,
    email: string,
    displayName: string | null,
    lang: SupportedLanguage,
    remainingCodesCount: number,
  ): Promise<void> {
    try {
      await this.mailProducer.enqueueTwoFactorNotice({
        email,
        userName: displayName ?? undefined,
        variant: 'recovery_used',
        remainingCodesCount,
        lang,
      });
    } catch (error) {
      this.logger.securityEvent(
        'auth.recovery_notice_failed',
        {
          userId,
          recipientHash: hashMailRecipient(email),
          reason: error instanceof Error ? error.name : 'unknown',
        },
        'error',
      );
    }
  }

  private async issueLoginSession(
    userId: string,
    normalizedEmail: string,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<SessionTokenResult> {
    const maxActiveSessions = this.config.getOrThrow('MAX_ACTIVE_SESSIONS', {
      infer: true,
    });
    const { session, user, evictedSessionIds } =
      await this.transactionService.runInTransaction(async (entityManager) => {
        await this.sessionsService.lockUserSessions(userId, entityManager);
        const lockedUser = await this.usersService.findUserById(
          userId,
          entityManager,
        );
        if (
          !lockedUser ||
          lockedUser.status !== UserStatus.ACTIVE ||
          !lockedUser.emailVerifiedAt
        ) {
          throw this.invalidLogin();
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
            eventType: AuthAuditEventType.LOGIN_SUCCESS,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.INFO,
            userId: lockedUser.id,
            sessionId: created.sessionId,
            metadata: {
              method: 'password',
              evictedSessionCount: evicted.length,
            },
            ipAddress: deviceInfo.ipAddress,
            userAgent: deviceInfo.userAgent,
            deviceId: deviceInfo.deviceId,
          },
          entityManager,
        );
        return {
          session: created,
          user: lockedUser,
          evictedSessionIds: evicted,
        };
      });

    try {
      return await this.authSessionIssuer.finalize(session, reply, {
        afterActivation: async () => {
          await this.loginAttempts.reset(normalizedEmail);
          for (const sessionId of evictedSessionIds) {
            await this.sessionsService.revokeSession(
              sessionId,
              SessionRevokeReason.MAX_SESSIONS_EXCEEDED,
              user.id,
            );
          }
        },
      });
    } catch (error) {
      this.authAudit.emitPostTx({
        eventType: AuthAuditEventType.LOGIN_FAILED,
        outcome: AuthAuditOutcome.FAILURE,
        severity: AuthAuditSeverity.WARN,
        userId: user.id,
        failureReason: 'activation_failed',
        metadata: { compensatedSessionId: session.sessionId },
        ipAddress: deviceInfo.ipAddress,
        userAgent: deviceInfo.userAgent,
        deviceId: deviceInfo.deviceId,
      });
      throw error;
    }
  }

  private invalidChallenge(): AppException {
    return AppException.unauthorized(
      ErrorCode.AUTH_CODE_INVALID,
      'error.unauthorized',
    );
  }

  private async verifyDummyPassword(password: string): Promise<boolean> {
    if (!this.dummyPasswordHash) {
      throw new Error('Dummy password hash was not initialized');
    }
    await this.hashingService.verify(
      password,
      this.dummyPasswordHash,
      this.pepperService.currentVersion,
    );
    return false;
  }

  private async rehashPassword(
    userId: string,
    currentHash: string,
    password: string,
  ): Promise<void> {
    try {
      const { hash, pepperVersion } = await this.hashingService.hash(password);
      await this.userCredentialRepo.updatePasswordHash(
        userId,
        currentHash,
        hash,
        pepperVersion,
      );
    } catch (error) {
      this.logger.warn('Password rehash after login failed', {
        userId,
        reason: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  private invalidLogin(): AppException {
    return AppException.unauthorized(
      ErrorCode.AUTH_INVALID_CREDENTIALS,
      'error.unauthorized',
    );
  }

  private userAgentHash(userAgent: string): string {
    return createHash('sha256').update(userAgent).digest('hex');
  }
}
