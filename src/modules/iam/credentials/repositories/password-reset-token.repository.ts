import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BaseRepository } from '@infrastructure/database/base.repository.js';
import { PasswordResetTokenEntity } from '../entities/password-reset-token.entity.js';
import { EntityManager, Repository } from 'typeorm';

@Injectable()
export class PasswordResetTokenRepository extends BaseRepository<PasswordResetTokenEntity> {
  constructor(
    @InjectRepository(PasswordResetTokenEntity)
    repo: Repository<PasswordResetTokenEntity>,
  ) {
    super(repo);
  }

  findByLocator(
    locator: string,
    entityManager?: EntityManager,
  ): Promise<PasswordResetTokenEntity | null> {
    return this.findOne({ where: { id: locator } }, entityManager);
  }

  lockByLocator(
    locator: string,
    entityManager: EntityManager,
  ): Promise<PasswordResetTokenEntity | null> {
    return this.createQueryBuilder('resetToken', entityManager)
      .setLock('pessimistic_write')
      .where('"resetToken"."id" = :locator', { locator })
      .getOne();
  }

  invalidateUnusedForUser(
    userId: string,
    usedAt: Date,
    entityManager: EntityManager,
  ): Promise<number> {
    return this.createQueryBuilder(undefined, entityManager)
      .update(PasswordResetTokenEntity)
      .set({ usedAt })
      .where('"user_id" = :userId AND "used_at" IS NULL', { userId })
      .execute()
      .then(({ affected }) => affected ?? 0);
  }

  consumeIfActive(
    locator: string,
    consumedAt: Date,
    entityManager: EntityManager,
  ): Promise<boolean> {
    return this.createQueryBuilder(undefined, entityManager)
      .update(PasswordResetTokenEntity)
      .set({ usedAt: consumedAt })
      .where(
        '"id" = :locator AND "used_at" IS NULL AND "expires_at" > :consumedAt',
        { locator, consumedAt },
      )
      .execute()
      .then(({ affected }) => affected === 1);
  }

  invalidateIfUnused(locator: string, usedAt: Date): Promise<boolean> {
    return this.createQueryBuilder()
      .update(PasswordResetTokenEntity)
      .set({ usedAt })
      .where('"id" = :locator AND "used_at" IS NULL', { locator })
      .execute()
      .then(({ affected }) => affected === 1);
  }

  async pruneOlderThan(
    cutoff: Date,
    batchSize = 500,
    maxBatches = 200,
  ): Promise<number> {
    let deleted = 0;
    for (let batch = 0; batch < maxBatches; batch++) {
      const rows = (await this.repo.query(
        `WITH batch AS (
           SELECT "id"
           FROM "password_reset_tokens"
           WHERE "expires_at" < $1
              OR ("used_at" IS NOT NULL AND "used_at" < $1)
           ORDER BY "created_at" ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED
         ),
         deleted AS (
           DELETE FROM "password_reset_tokens"
           WHERE "id" IN (SELECT "id" FROM batch)
           RETURNING "id"
         )
         SELECT count(*)::int AS "deletedCount" FROM deleted`,
        [cutoff, batchSize],
      )) as Array<{ deletedCount: number }>;
      const count = Number(rows[0]?.deletedCount ?? 0);
      deleted += count;
      if (count < batchSize) return deleted;
    }
    return deleted;
  }
}
