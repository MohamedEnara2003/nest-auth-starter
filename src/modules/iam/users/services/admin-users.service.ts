import { Injectable } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { Paginated } from '@common/pagination/pagination.types.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { DEFAULT_LANGUAGE } from '@common/types/i18n.type.js';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditService } from '@modules/iam/auth-audit/services/auth-audit.service.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import {
  ADMIN_ASSIGNABLE_ROLES,
  type AdminCreateUserDto,
} from '../dtos/admin-create-user.dto.js';
import type { AdminUpdateUserDto } from '../dtos/admin-update-user.dto.js';
import {
  AdminUserDetailResponseDto,
  AdminUserResponseDto,
} from '../dtos/admin-user-response.dto.js';
import type { ListAdminUsersQueryDto } from '../dtos/admin-users-query.dto.js';
import { UserStatus } from '../enums/user-status.enum.js';
import { UserRepository } from '../repositories/user.repository.js';

const POSTGRES_UNIQUE_VIOLATION_SQLSTATE = '23505';

function isUniqueViolation(error: unknown): boolean {
  if (error instanceof QueryFailedError) {
    const driverError = error.driverError as { code?: unknown } | undefined;
    return driverError?.code === POSTGRES_UNIQUE_VIOLATION_SQLSTATE;
  }
  return false;
}

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly userRepo: UserRepository,
    private readonly userCredentialRepo: UserCredentialRepository,
    private readonly hashing: HashingService,
    private readonly sessionsService: SessionsService,
    private readonly transactions: TransactionService,
    private readonly authAudit: AuthAuditService,
    private readonly logger: AppLogger,
  ) {}

  async findAll(
    query: ListAdminUsersQueryDto,
  ): Promise<Paginated<AdminUserResponseDto>> {
    const page = await this.userRepo.findPaginated(query);
    return page.map((user) => AdminUserResponseDto.fromEntity(user));
  }

  async findById(id: string): Promise<AdminUserDetailResponseDto> {
    const user = await this.userRepo.findByIdWithRelations(id);
    if (!user || user.status === UserStatus.DELETED) {
      throw AppException.notFound();
    }
    return AdminUserDetailResponseDto.fromEntity(user);
  }

  async create(
    dto: AdminCreateUserDto,
    actor: AuthenticatedUser,
  ): Promise<AdminUserResponseDto> {
    const role = dto.role ?? SystemRoleEnum.USER;
    this.assertAssignableRole(actor, role);

    const email = dto.email.trim().toLowerCase();
    const { hash, pepperVersion } = await this.hashing.hash(dto.password);

    const created = await this.transactions.runInTransaction(
      async (entityManager) => {
        let user;
        try {
          user = await this.userRepo.save(
            {
              email,
              emailVerifiedAt: new Date(),
              displayName: dto.displayName ?? null,
              locale: dto.locale ?? DEFAULT_LANGUAGE,
              role,
              status: UserStatus.ACTIVE,
            },
            entityManager,
          );
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw AppException.conflict(ErrorCode.AUTH_EMAIL_ALREADY_EXISTS);
          }
          throw error;
        }

        await this.userCredentialRepo.createCredential(
          {
            userId: user.id,
            passwordHash: hash,
            pepperVersion,
          },
          entityManager,
        );

        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.SIGNUP_COMPLETED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.INFO,
            userId: user.id,
            actorId: actor.userId,
            metadata: {
              locale: user.locale,
              ...(user.displayName ? { displayName: user.displayName } : {}),
            },
          },
          entityManager,
        );

        return user;
      },
    );

    this.logger.securityEvent('admin.user_created', {
      actorId: actor.userId,
      targetUserId: created.id,
      role,
    });

    return AdminUserResponseDto.fromEntity(created);
  }

  async update(
    id: string,
    dto: AdminUpdateUserDto,
    actor: AuthenticatedUser,
  ): Promise<AdminUserResponseDto> {
    if (dto.role !== undefined) {
      this.assertAssignableRole(actor, dto.role);
    }

    const { updated, shouldRevokeSessions, revokedIds } =
      await this.transactions.runInTransaction(async (entityManager) => {
        await this.sessionsService.lockUserSessions(id, entityManager);
        const target = await this.userRepo.findOne(
          { where: { id } },
          entityManager,
        );
        if (!target || target.status === UserStatus.DELETED) {
          throw AppException.notFound();
        }
        this.assertCanMutateTarget(actor, target.id, target.role);

        const updates: { status?: UserStatus; role?: SystemRoleEnum } = {};
        if (dto.status !== undefined) updates.status = dto.status;
        if (dto.role !== undefined) updates.role = dto.role;

        if (Object.keys(updates).length > 0) {
          await this.userRepo.update({ id }, updates, entityManager);
        }

        const statusSuspended = dto.status === UserStatus.SUSPENDED;
        const roleChanged =
          dto.role !== undefined && dto.role !== target.role;
        const revokeNeeded = statusSuspended || roleChanged;

        let revokedSessionIds: string[] = [];
        if (revokeNeeded) {
          const revokeReason = statusSuspended
            ? SessionRevokeReason.ACCOUNT_SUSPENDED
            : SessionRevokeReason.ROLE_CHANGED;
          revokedSessionIds =
            await this.sessionsService.revokeUserSessionsInTransaction(
              id,
              revokeReason,
              entityManager,
            );
        }

        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.ACCOUNT_STATUS_CHANGED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.WARN,
            userId: id,
            actorId: actor.userId,
            metadata: {
              nextStatus: dto.status ?? target.status,
              ...(revokedSessionIds.length > 0
                ? { revokedSessionCount: revokedSessionIds.length }
                : {}),
            },
          },
          entityManager,
        );

        const refreshed = await this.userRepo.findOne(
          { where: { id } },
          entityManager,
        );
        if (!refreshed) {
          throw AppException.notFound();
        }
        return {
          updated: refreshed,
          shouldRevokeSessions: revokeNeeded,
          revokedIds: revokedSessionIds,
        };
      });

    if (shouldRevokeSessions) {
      await this.sessionsService.writeRevocationState(revokedIds);
    }

    this.logger.securityEvent('admin.user_updated', {
      actorId: actor.userId,
      targetUserId: id,
      status: updated.status,
      role: updated.role,
    });

    return AdminUserResponseDto.fromEntity(updated);
  }

  async remove(id: string, actor: AuthenticatedUser): Promise<void> {
    const revokedIds = await this.transactions.runInTransaction(
      async (entityManager) => {
        await this.sessionsService.lockUserSessions(id, entityManager);
        const target = await this.userRepo.findOne(
          { where: { id } },
          entityManager,
        );
        if (!target || target.status === UserStatus.DELETED) {
          throw AppException.notFound();
        }
        this.assertCanMutateTarget(actor, target.id, target.role);

        await this.userRepo.update(
          { id },
          { status: UserStatus.DELETED, deletedAt: new Date() },
          entityManager,
        );

        const revokedSessionIds =
          await this.sessionsService.revokeUserSessionsInTransaction(
            id,
            SessionRevokeReason.ACCOUNT_DELETED,
            entityManager,
          );

        await this.authAudit.recordInTransaction(
          {
            eventType: AuthAuditEventType.ACCOUNT_DELETED,
            outcome: AuthAuditOutcome.SUCCESS,
            severity: AuthAuditSeverity.CRITICAL,
            userId: id,
            actorId: actor.userId,
            metadata: {
              initiator: 'system',
              revokedSessionCount: revokedSessionIds.length,
            },
          },
          entityManager,
        );

        return revokedSessionIds;
      },
    );

    await this.sessionsService.writeRevocationState(revokedIds);

    this.logger.securityEvent('admin.user_deleted', {
      actorId: actor.userId,
      targetUserId: id,
    });
  }

  private assertAssignableRole(
    actor: AuthenticatedUser,
    role: SystemRoleEnum,
  ): void {
    if (!(ADMIN_ASSIGNABLE_ROLES as readonly SystemRoleEnum[]).includes(role)) {
      throw AppException.forbidden();
    }
    if (
      role === SystemRoleEnum.ADMIN &&
      actor.role !== SystemRoleEnum.SUPER_ADMIN
    ) {
      throw AppException.forbidden();
    }
  }

  private assertCanMutateTarget(
    actor: AuthenticatedUser,
    targetId: string,
    targetRole: SystemRoleEnum,
  ): void {
    if (targetId === actor.userId) {
      throw AppException.forbidden();
    }
    if (targetRole === SystemRoleEnum.SUPER_ADMIN) {
      throw AppException.forbidden();
    }
    if (
      targetRole === SystemRoleEnum.ADMIN &&
      actor.role !== SystemRoleEnum.SUPER_ADMIN
    ) {
      throw AppException.forbidden();
    }
  }
}
