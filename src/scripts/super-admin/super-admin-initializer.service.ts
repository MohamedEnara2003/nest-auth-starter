import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Injectable } from '@nestjs/common';
import { Repository } from 'typeorm';
import type { EntityManager } from 'typeorm';
import {
  EmailField,
  PasswordField,
  UserNameField,
} from '@common/decorators/validations/field.decorator.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { UserCredentialEntity } from '@modules/iam/credentials/entities/user-credential.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { SessionRevocationWriter } from '@modules/iam/sessions/services/session-revocation-writer.service.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import type { EnvConfig } from '@config/env.schema.js';

class SuperAdminInput {
  @EmailField()
  email!: string;

  @PasswordField()
  password!: string;

  @UserNameField()
  name!: string;
}

export type SuperAdminInitializationOutcome =
  | 'already_initialized'
  | 'promoted'
  | 'created';

export interface SuperAdminInitializationResult {
  outcome: SuperAdminInitializationOutcome;
  userId: string;
}

interface InitializationTransactionResult {
  result: SuperAdminInitializationResult;
  revokedSessionIds: string[];
}

export class SuperAdminInitializationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SuperAdminInitializationError';
  }
}

class RetryableInitializationError extends Error {
  constructor() {
    super('Target user state changed during initialization.');
    this.name = 'RetryableInitializationError';
  }
}

@Injectable()
export class SuperAdminInitializer {
  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    @InjectRepository(UserEntity)
    private readonly userRepo: Repository<UserEntity>,
    private readonly transactions: TransactionService,
    private readonly hashing: HashingService,
    private readonly sessionRevocationWriter: SessionRevocationWriter,
  ) {}

  async run(): Promise<SuperAdminInitializationResult> {
    const input = this.readInput();

    try {
      return await this.attempt(input);
    } catch (error) {
      if (
        !(error instanceof RetryableInitializationError) &&
        !this.isEmailUniqueViolation(error)
      ) {
        throw error;
      }
      // retry واحدة بس في transaction جديدة
      return this.attempt(input);
    }
  }

  private async attempt(
    input: SuperAdminInput,
  ): Promise<SuperAdminInitializationResult> {
    // hash برا الـ transaction، وبس لو الإيميل غير موجود
    const exists = await this.userRepo.exists({
      where: { email: input.email },
      withDeleted: true,
    });
    const password = exists ? null : await this.hashing.hash(input.password);

    const transactionResult = await this.transactions.runInTransaction(
      async (entityManager): Promise<InitializationTransactionResult> => {
        await this.lockEmail(entityManager, input.email);
        const userRepo = entityManager.getRepository(UserEntity);

        const user = await userRepo.findOne({
          where: { email: input.email },
          withDeleted: true,
          lock: { mode: 'pessimistic_write' },
        });

        if (user) {
          return this.promote(entityManager, user);
        }
        if (!password) {
          throw new RetryableInitializationError();
        }

        const created = await userRepo.save(
          userRepo.create({
            email: input.email,
            displayName: input.name,
            emailVerifiedAt: new Date(),
            role: SystemRoleEnum.SUPER_ADMIN,
            status: UserStatus.ACTIVE,
          }),
        );
        await entityManager.getRepository(UserCredentialEntity).insert({
          userId: created.id,
          passwordHash: password.hash,
          pepperVersion: password.pepperVersion,
        });

        return {
          result: { outcome: 'created', userId: created.id },
          revokedSessionIds: [],
        };
      },
    );

    if (transactionResult.revokedSessionIds.length > 0) {
      await this.sessionRevocationWriter.revokeMany(
        transactionResult.revokedSessionIds,
      );
    }
    return transactionResult.result;
  }

  private async promote(
    entityManager: EntityManager,
    user: UserEntity,
  ): Promise<{
    result: SuperAdminInitializationResult;
    revokedSessionIds: string[];
  }> {
    if (user.role === SystemRoleEnum.SUPER_ADMIN) {
      return {
        result: { outcome: 'already_initialized', userId: user.id },
        revokedSessionIds: [],
      };
    }

    // Guards: ماتعملش promote لحساب مش موثوق
    // (شيل سطر deletedAt لو الـ entity ماعندهاش soft delete)
    if (user.deletedAt) {
      throw new SuperAdminInitializationError(
        'Target account is deleted; refusing to promote.',
      );
    }
    if (!user.emailVerifiedAt) {
      throw new SuperAdminInitializationError(
        'Target account email is not verified; refusing to promote.',
      );
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new SuperAdminInitializationError(
        'Target account is not active; refusing to promote.',
      );
    }

    await entityManager
      .getRepository(UserEntity)
      .update({ id: user.id }, { role: SystemRoleEnum.SUPER_ADMIN });

    const revokedSessions = await entityManager
      .getRepository(UserSessionEntity)
      .createQueryBuilder()
      .update(UserSessionEntity)
      .set({
        revokedAt: new Date(),
        revokeReason: SessionRevokeReason.ADMIN_REVOKED,
      })
      .where('"user_id" = :userId AND "revoked_at" IS NULL', {
        userId: user.id,
      })
      .returning('id')
      .execute();

    return {
      result: { outcome: 'promoted', userId: user.id },
      revokedSessionIds: (revokedSessions.raw as Array<{ id: string }>).map(
        ({ id }) => id,
      ),
    };
  }

  private readInput(): SuperAdminInput {
    const candidate = plainToInstance(SuperAdminInput, {
      email: this.config.get('SUPER_ADMIN_EMAIL', { infer: true }),
      password: this.config.get('SUPER_ADMIN_PASS', { infer: true }),
      name: this.config.get('SUPER_ADMIN_NAME', { infer: true }),
    });
    const errors = validateSync(candidate);
    if (errors.length > 0) {
      const names: Record<string, string> = {
        email: 'SUPER_ADMIN_EMAIL',
        password: 'SUPER_ADMIN_PASS',
        name: 'SUPER_ADMIN_NAME',
      };
      const invalid = [...new Set(errors.map(({ property }) => property))].map(
        (property) => names[property] ?? property,
      );
      throw new SuperAdminInitializationError(
        `Invalid or missing bootstrap configuration: ${invalid.join(', ')}`,
      );
    }
    return candidate;
  }

  private async lockEmail(
    entityManager: EntityManager,
    email: string,
  ): Promise<void> {
    await entityManager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [email],
    );
  }

  private isEmailUniqueViolation(error: unknown): boolean {
    if (
      typeof error !== 'object' ||
      error === null ||
      !('driverError' in error)
    ) {
      return false;
    }
    const driverError = error.driverError;
    return (
      typeof driverError === 'object' &&
      driverError !== null &&
      'code' in driverError &&
      driverError.code === '23505' &&
      'constraint' in driverError &&
      driverError.constraint === 'users_email_uq'
    );
  }
}