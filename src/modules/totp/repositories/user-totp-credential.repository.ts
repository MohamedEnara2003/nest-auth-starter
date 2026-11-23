import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BaseRepository } from '@infrastructure/database/base.repository.js';
import { EntityManager, Repository } from 'typeorm';
import { UserTotpCredentialEntity } from '../entities/user-totp-credential.entity.js';

export interface ReencryptedTotpSecret {
  encryptedSecret: Buffer;
  keyVersion: number;
}

@Injectable()
export class UserTotpCredentialRepository extends BaseRepository<UserTotpCredentialEntity> {
  constructor(
    @InjectRepository(UserTotpCredentialEntity)
    repo: Repository<UserTotpCredentialEntity>,
  ) {
    super(repo);
  }

  insertForUser(
    data: {
      userId: string;
      encryptedSecret: Buffer;
      keyVersion: number;
      lastUsedStep: number | null;
    },
    entityManager: EntityManager,
  ): Promise<UserTotpCredentialEntity> {
    if (
      data.lastUsedStep !== null &&
      (!Number.isSafeInteger(data.lastUsedStep) || data.lastUsedStep < 0)
    ) {
      throw new Error('Invalid TOTP time step');
    }

    return this.save(
      {
        userId: data.userId,
        encryptedSecret: data.encryptedSecret,
        keyVersion: data.keyVersion,
        lastUsedStep:
          data.lastUsedStep === null ? null : String(data.lastUsedStep),
      },
      entityManager,
    );
  }

  findByUserId(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<UserTotpCredentialEntity | null> {
    return this.findOne({ where: { userId } }, entityManager);
  }

  existsForUser(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<boolean> {
    return this.exists({ where: { userId } }, entityManager);
  }

  /**
   * Monotonic step update that serves as the single source of truth against
   * TOTP replay and optionally applies lazy secret re-encryption in the same UPDATE.
   * Explicitly updates `updated_at = now()` because raw/QueryBuilder UPDATEs bypass
   * TypeORM's save lifecycle.
   */
  async updateLastUsedStepIfNewer(
    userId: string,
    step: number,
    reencrypted: ReencryptedTotpSecret | null,
    entityManager: EntityManager,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(step) || step < 0) {
      throw new Error('Invalid TOTP time step');
    }

    const updateSet: {
      lastUsedStep: string;
      updatedAt: () => string;
      encryptedSecret?: Buffer;
      keyVersion?: number;
    } = {
      lastUsedStep: String(step),
      updatedAt: () => 'now()',
    };

    if (reencrypted) {
      updateSet.encryptedSecret = reencrypted.encryptedSecret;
      updateSet.keyVersion = reencrypted.keyVersion;
    }

    const result = await this.createQueryBuilder(undefined, entityManager)
      .update(UserTotpCredentialEntity)
      .set(updateSet)
      .where(
        '"user_id" = :userId AND ("last_used_step" IS NULL OR "last_used_step" < :step)',
        { userId, step: String(step) },
      )
      .execute();

    return result.affected === 1;
  }

  async deleteForUser(
    userId: string,
    entityManager: EntityManager,
  ): Promise<number> {
    const result = await this.getRepo(entityManager).delete({ userId });
    return result.affected ?? 0;
  }
}
