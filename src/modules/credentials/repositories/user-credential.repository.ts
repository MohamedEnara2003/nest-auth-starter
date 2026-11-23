import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BaseRepository } from '@infrastructure/database/base.repository.js';
import { EntityManager, Repository } from 'typeorm';
import { UserCredentialEntity } from '../entities/user-credential.entity.js';

@Injectable()
export class UserCredentialRepository extends BaseRepository<UserCredentialEntity> {
  constructor(
    @InjectRepository(UserCredentialEntity)
    repo: Repository<UserCredentialEntity>,
  ) {
    super(repo);
  }

  createCredential(
    data: {
      userId: string;
      passwordHash: string;
      pepperVersion: number;
    },
    entityManager: EntityManager,
  ): Promise<UserCredentialEntity> {
    return this.save(data, entityManager);
  }

  findByUserId(userId: string): Promise<UserCredentialEntity | null> {
    return this.findOne({ where: { userId } });
  }

  existsForUser(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<boolean> {
    return this.exists({ where: { userId } }, entityManager);
  }

  findByUserIdForUpdate(
    userId: string,
    entityManager: EntityManager,
  ): Promise<UserCredentialEntity | null> {
    return this.createQueryBuilder('credential', entityManager)
      .setLock('pessimistic_write')
      .where('"credential"."user_id" = :userId', { userId })
      .getOne();
  }

  /**
   * Conditional update so a concurrent password write is never silently
   * overwritten with a hash derived from an older login attempt.
   */
  updatePasswordHash(
    userId: string,
    currentHash: string,
    passwordHash: string,
    pepperVersion: number,
    entityManager?: EntityManager,
  ): Promise<boolean> {
    return this.createQueryBuilder(undefined, entityManager)
      .update(UserCredentialEntity)
      .set({ passwordHash, pepperVersion, passwordChangedAt: new Date() })
      .where('"user_id" = :userId AND "password_hash" = :currentHash', {
        userId,
        currentHash,
      })
      .execute()
      .then((result) => result.affected === 1);
  }
}
