import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BaseRepository } from '@infrastructure/database/base.repository.js';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { UserRecoveryCodeEntity } from '../entities/user-recovery-code.entity.js';

export interface HashedRecoveryCodeRecord {
  codeHash: Buffer;
  pepperVersion: number;
}

@Injectable()
export class UserRecoveryCodeRepository extends BaseRepository<UserRecoveryCodeEntity> {
  constructor(
    @InjectRepository(UserRecoveryCodeEntity)
    repo: Repository<UserRecoveryCodeEntity>,
  ) {
    super(repo);
  }

  async replaceForUser(
    userId: string,
    codes: ReadonlyArray<HashedRecoveryCodeRecord>,
    entityManager: EntityManager,
  ): Promise<void> {
    await this.getRepo(entityManager).delete({ userId });
    if (codes.length === 0) return;

    await this.insertMany(
      codes.map((code) => ({
        userId,
        codeHash: code.codeHash,
        pepperVersion: code.pepperVersion,
        usedAt: null,
      })),
      entityManager,
    );
  }

  /** Atomically consumes a single unused recovery code matching any configured pepper digest. */
  async consumeIfUnused(
    userId: string,
    codeHashes: Buffer | readonly Buffer[],
    entityManager: EntityManager,
  ): Promise<boolean> {
    const hashes = (
      Array.isArray(codeHashes) ? codeHashes : [codeHashes]
    ) as Buffer[];
    if (hashes.length === 0) return false;

    const result = await this.createQueryBuilder(undefined, entityManager)
      .update(UserRecoveryCodeEntity)
      .set({ usedAt: () => 'now()' })
      .where(
        '"user_id" = :userId AND "used_at" IS NULL AND "code_hash" IN (:...hashes)',
        { userId, hashes },
      )
      .execute();

    return result.affected === 1;
  }

  countUnused(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<number> {
    return this.count({ where: { userId, usedAt: IsNull() } }, entityManager);
  }

  async deleteForUser(
    userId: string,
    entityManager: EntityManager,
  ): Promise<number> {
    const result = await this.getRepo(entityManager).delete({ userId });
    return result.affected ?? 0;
  }
}
