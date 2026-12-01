import { Injectable } from '@nestjs/common';
import { UserRepository } from './repositories/user.repository.js';
import { EntityManager } from 'typeorm';
import { UserEntity } from './entities/user.entity.js';
import { UserStatus } from './enums/user-status.enum.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { CredentialVerificationService } from '@modules/iam/credentials/services/credential-verification.service.js';
import { OAuthAccountService } from '@modules/iam/oauth/services/oauth-account.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import {
  assertSecondFactorPresent,
  verifySecondFactorStepUp,
} from '@modules/iam/totp/helpers/second-factor-step-up.helper.js';
import { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditService } from '@modules/iam/auth-audit/services/auth-audit.service.js';
import type { DeleteAccountDto } from './dtos/delete-account.dto.js';
import type { CreateUserParams } from './interfaces/create-user.interface.js';
import type { UserProfile } from './interfaces/user-profile.interface.js';
import type { UpdateProfileDto } from './dtos/update-profile.dto.js';

@Injectable()
export class UsersService {
  constructor(
    private readonly userRepo: UserRepository,
    private readonly sessionsService: SessionsService,
    private readonly credentialVerification: CredentialVerificationService,
    private readonly userCredentialRepo: UserCredentialRepository,
    private readonly transactions: TransactionService,
    private readonly logger: AppLogger,
    private readonly totpService: TotpService,
    private readonly oauthAccountService: OAuthAccountService,
    private readonly authAudit: AuthAuditService,
  ) {}

  async getProfile(userId: string): Promise<UserProfile> {
    const user = await this.findUserById(userId);
    if (!user || user.status === UserStatus.DELETED) {
      throw AppException.notFound();
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw AppException.unauthorized(ErrorCode.AUTH_ACCOUNT_SUSPENDED);
    }
    const hasPassword = await this.userCredentialRepo.existsForUser(user.id);
    return this.toUserProfile(user, hasPassword);
  }

  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
  ): Promise<UserProfile> {
    const current = await this.findUserById(userId);
    if (!current || current.status === UserStatus.DELETED) {
      throw AppException.notFound();
    }
    if (current.status !== UserStatus.ACTIVE) {
      throw AppException.unauthorized(ErrorCode.AUTH_ACCOUNT_SUSPENDED);
    }

    const updates: Partial<Pick<UserEntity, 'displayName' | 'locale'>> = {};
    if (dto.displayName !== undefined) {
      updates.displayName = dto.displayName;
    }
    if (dto.locale !== undefined) {
      updates.locale = dto.locale;
    }

    if (Object.keys(updates).length === 0) {
      const hasPassword = await this.userCredentialRepo.existsForUser(
        current.id,
      );
      return this.toUserProfile(current, hasPassword);
    }

    const result = await this.userRepo.update(
      { id: userId, status: UserStatus.ACTIVE },
      updates,
    );
    if (result.affected !== 1) {
      throw AppException.notFound();
    }

    const updated = await this.findUserById(userId);
    if (!updated || updated.status !== UserStatus.ACTIVE) {
      throw AppException.notFound();
    }
    const hasPassword = await this.userCredentialRepo.existsForUser(updated.id);
    return this.toUserProfile(updated, hasPassword);
  }

  async deleteAccount(userId: string, dto: DeleteAccountDto): Promise<void> {
    const credential = await this.credentialVerification.verifyPassword(
      userId,
      dto.password,
      'account_delete',
    );
    if (!credential) {
      throw AppException.unauthorized(
        ErrorCode.AUTH_INVALID_CREDENTIALS,
        'error.unauthorized',
      );
    }

    const preUser = await this.findUserById(userId);
    if (!preUser || preUser.status !== UserStatus.ACTIVE) {
      throw AppException.unauthorized(
        ErrorCode.AUTH_INVALID_CREDENTIALS,
        'error.unauthorized',
      );
    }
    if (preUser.twoFactorEnabled) {
      assertSecondFactorPresent(dto);
    }

    const revokedSessionIds = await this.transactions.runInTransaction(
      async (entityManager) => {
        await this.sessionsService.lockUserSessions(userId, entityManager);
        const lockedUser = await this.findUserById(userId, entityManager);
        if (!lockedUser || lockedUser.status !== UserStatus.ACTIVE) {
          throw AppException.unauthorized(
            ErrorCode.AUTH_INVALID_CREDENTIALS,
            'error.unauthorized',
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

        const updated = await this.userRepo.update(
          { id: userId, status: UserStatus.ACTIVE },
          {
            status: UserStatus.DELETED,
            deletedAt: new Date(),
            twoFactorEnabled: false,
          },
          entityManager,
        );
        if (updated.affected !== 1) {
          throw AppException.unauthorized(
            ErrorCode.AUTH_INVALID_CREDENTIALS,
            'error.unauthorized',
          );
        }

        await this.totpService.removeAllForUser(userId, entityManager);
        await this.oauthAccountService.removeAllForUser(userId, entityManager);

        const revoked = await this.sessionsService.revokeUserSessionsInTransaction(
          userId,
          SessionRevokeReason.ACCOUNT_DELETED,
          entityManager,
        );
        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.ACCOUNT_DELETED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.CRITICAL,
            userId,
            metadata: {
              initiator: 'self',
              revokedSessionCount: revoked.length,
            },
          },
          entityManager,
        );
        return revoked;
      },
    );

    await this.sessionsService.writeRevocationState(revokedSessionIds);
    await this.totpService.clearPendingState(userId);
  }

  private toUserProfile(user: UserEntity, hasPassword: boolean): UserProfile {
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      locale: user.locale,
      role: user.role,
      status: user.status,
      twoFactorEnabled: user.twoFactorEnabled,
      hasPassword,
      createdAt: user.createdAt,
    };
  }

  findUserById(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<UserEntity | null> {
    return this.userRepo.findOne({ where: { id: userId } }, entityManager);
  }

  findByNormalizedEmail(
    email: string,
    entityManager?: EntityManager,
  ): Promise<UserEntity | null> {
    return this.userRepo.findOne(
      { where: { email: email.trim().toLowerCase() } },
      entityManager,
    );
  }

  async createUser(
    params: CreateUserParams,
    entityManager: EntityManager,
  ): Promise<UserEntity> {
    const { email, displayName, locale, markEmailVerified, geo } = params;

    return this.userRepo.save(
      {
        email: email.trim().toLowerCase(),
        displayName,
        locale,
        emailVerifiedAt: markEmailVerified ? new Date() : null,
        ...(geo && {
        signupIp: geo.signupIp,
        signupCountry: geo.signupCountry,
        signupRegion: geo.signupRegion,
        signupCity: geo.signupCity,
        signupTimezone: geo.signupTimezone,
        signupGeoSource: geo.signupGeoSource,
        signupGeoResolvedAt: geo.signupGeoResolvedAt,
        })
      },
      entityManager,
    );
  }

  recordLogin(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<unknown> {
    return this.userRepo.update(
      { id: userId },
      { lastLoginAt: new Date() },
      entityManager,
    );
  }

  async setStatus(userId: string, status: UserStatus): Promise<void> {
    if (status === UserStatus.DELETED) {
      const revokedSessionIds = await this.transactions.runInTransaction(
        async (entityManager) => {
          await this.sessionsService.lockUserSessions(userId, entityManager);
          await this.totpService.removeAllForUser(userId, entityManager);
          await this.oauthAccountService.removeAllForUser(
            userId,
            entityManager,
          );
          await this.userRepo.update(
            { id: userId },
            {
              status: UserStatus.DELETED,
              deletedAt: new Date(),
              twoFactorEnabled: false,
            },
            entityManager,
          );
          const revoked =
            await this.sessionsService.revokeUserSessionsInTransaction(
              userId,
              SessionRevokeReason.ACCOUNT_DELETED,
              entityManager,
            );
          await this.authAudit.recordInTransaction(
            {
              eventType: AuthAuditEventType.ACCOUNT_DELETED,
              outcome: AuthAuditOutcome.SUCCESS,
              severity: AuthAuditSeverity.CRITICAL,
              userId,
              metadata: {
                initiator: 'system',
                revokedSessionCount: revoked.length,
              },
            },
            entityManager,
          );
          return revoked;
        },
      );
      await this.sessionsService.writeRevocationState(revokedSessionIds);
      await this.totpService.clearPendingState(userId);
      return;
    }

    const revokedSessionIds = await this.transactions.runInTransaction(
      async (entityManager) => {
        await this.userRepo.update(
          { id: userId },
          {
            status,
            deletedAt: null,
          },
          entityManager,
        );
        const revoked =
          status !== UserStatus.ACTIVE
            ? await this.sessionsService.revokeUserSessionsInTransaction(
                userId,
                SessionRevokeReason.ACCOUNT_SUSPENDED,
                entityManager,
              )
            : [];
        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.ACCOUNT_STATUS_CHANGED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.WARN,
            userId,
            metadata: {
              nextStatus: status,
              ...(status !== UserStatus.ACTIVE
                ? { revokedSessionCount: revoked.length }
                : {}),
            },
          },
          entityManager,
        );
        return revoked;
      },
    );
    if (revokedSessionIds.length > 0) {
      await this.sessionsService.writeRevocationState(revokedSessionIds);
    }
  }
}
