import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BaseRepository } from '@infrastructure/database/base.repository.js';
import type { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';
import { EntityManager, Repository } from 'typeorm';
import { UserOAuthAccountEntity } from '../entities/user-oauth-account.entity.js';

@Injectable()
export class UserOAuthAccountRepository extends BaseRepository<UserOAuthAccountEntity> {
  constructor(
    @InjectRepository(UserOAuthAccountEntity)
    repo: Repository<UserOAuthAccountEntity>,
  ) {
    super(repo);
  }

  findByProviderSubject(
    provider: OAuthProvider,
    providerSubject: string,
    entityManager?: EntityManager,
  ): Promise<UserOAuthAccountEntity | null> {
    return this.findOne(
      { where: { provider, providerSubject } },
      entityManager,
    );
  }

  findByUserId(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<UserOAuthAccountEntity[]> {
    return this.find(
      {
        where: { userId },
        order: { createdAt: 'ASC' },
      },
      entityManager,
    );
  }

  findByUserAndProvider(
    userId: string,
    provider: OAuthProvider,
    entityManager?: EntityManager,
  ): Promise<UserOAuthAccountEntity | null> {
    return this.findOne({ where: { userId, provider } }, entityManager);
  }

  countForUser(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<number> {
    return this.count({ where: { userId } }, entityManager);
  }

  async touchLastLogin(
    id: string,
    providerEmail: string | null,
    entityManager?: EntityManager,
  ): Promise<void> {
    await this.createQueryBuilder(undefined, entityManager)
      .update(UserOAuthAccountEntity)
      .set({
        providerEmail:
          providerEmail !== null ? providerEmail.trim().toLowerCase() : null,
        lastLoginAt: () => 'now()',
        updatedAt: () => 'now()',
      })
      .where('"id" = :id', { id })
      .execute();
  }

  async deleteByUserAndProvider(
    userId: string,
    provider: OAuthProvider,
    entityManager?: EntityManager,
  ): Promise<boolean> {
    const result = await this.getRepo(entityManager).delete({
      userId,
      provider,
    });
    return (result.affected ?? 0) > 0;
  }

  async deleteAllForUser(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<void> {
    await this.getRepo(entityManager).delete({ userId });
  }
}
