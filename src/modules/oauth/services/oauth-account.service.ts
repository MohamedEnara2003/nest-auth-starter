import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';
import type { UserOAuthAccountEntity } from '../entities/user-oauth-account.entity.js';
import type { LinkedAccountView } from '../interfaces/oauth.interface.js';
import { UserOAuthAccountRepository } from '../repositories/user-oauth-account.repository.js';

export interface LinkOAuthAccountParams {
  userId: string;
  provider: OAuthProvider;
  providerSubject: string;
  providerEmail: string | null;
  lastLoginAt?: Date | null;
}

@Injectable()
export class OAuthAccountService {
  constructor(
    private readonly oauthAccountRepo: UserOAuthAccountRepository,
  ) {}

  async listForUser(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<LinkedAccountView[]> {
    const accounts = await this.oauthAccountRepo.findByUserId(
      userId,
      entityManager,
    );
    return accounts.map((account) => ({
      provider: account.provider,
      providerEmail: account.providerEmail,
      linkedAt: account.createdAt,
      lastLoginAt: account.lastLoginAt,
    }));
  }

  linkAccount(
    params: LinkOAuthAccountParams,
    entityManager: EntityManager,
  ): Promise<UserOAuthAccountEntity> {
    return this.oauthAccountRepo.save(
      {
        userId: params.userId,
        provider: params.provider,
        providerSubject: params.providerSubject,
        providerEmail:
          params.providerEmail !== null
            ? params.providerEmail.trim().toLowerCase()
            : null,
        lastLoginAt: params.lastLoginAt ?? null,
      },
      entityManager,
    );
  }

  unlinkAccount(
    userId: string,
    provider: OAuthProvider,
    entityManager: EntityManager,
  ): Promise<boolean> {
    return this.oauthAccountRepo.deleteByUserAndProvider(
      userId,
      provider,
      entityManager,
    );
  }

  removeAllForUser(
    userId: string,
    entityManager: EntityManager,
  ): Promise<void> {
    return this.oauthAccountRepo.deleteAllForUser(userId, entityManager);
  }
}
