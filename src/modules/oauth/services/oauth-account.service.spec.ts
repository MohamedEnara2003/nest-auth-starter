import type { EntityManager } from 'typeorm';
import { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';
import type { UserOAuthAccountRepository } from '../repositories/user-oauth-account.repository.js';
import { OAuthAccountService } from './oauth-account.service.js';

describe('OAuthAccountService', () => {
  const em = {} as EntityManager;
  let repo: {
    findByUserId: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    deleteByUserAndProvider: ReturnType<typeof vi.fn>;
    deleteAllForUser: ReturnType<typeof vi.fn>;
  };
  let service: OAuthAccountService;

  beforeEach(() => {
    repo = {
      findByUserId: vi.fn(),
      save: vi.fn(),
      deleteByUserAndProvider: vi.fn(),
      deleteAllForUser: vi.fn(),
    };
    service = new OAuthAccountService(
      repo as unknown as UserOAuthAccountRepository,
    );
  });

  it('projects linked accounts without exposing providerSubject', async () => {
    const createdAt = new Date('2026-11-20T00:00:00.000Z');
    const lastLoginAt = new Date('2026-11-22T00:00:00.000Z');
    repo.findByUserId.mockResolvedValue([
      {
        id: 'row-1',
        userId: 'user-1',
        provider: OAuthProvider.GOOGLE,
        providerSubject: 'secret-sub-123',
        providerEmail: 'user@example.test',
        createdAt,
        lastLoginAt,
      },
    ]);

    const accounts = await service.listForUser('user-1');

    expect(accounts).toEqual([
      {
        provider: OAuthProvider.GOOGLE,
        providerEmail: 'user@example.test',
        linkedAt: createdAt,
        lastLoginAt,
      },
    ]);
    expect(accounts[0]).not.toHaveProperty('providerSubject');
    expect(accounts[0]).not.toHaveProperty('id');
  });

  it('normalizes email on linkAccount and delegates unlinkAccount and removeAllForUser', async () => {
    repo.save.mockResolvedValue({ id: 'row-1' });
    repo.deleteByUserAndProvider.mockResolvedValue(true);
    repo.deleteAllForUser.mockResolvedValue(undefined);

    await service.linkAccount(
      {
        userId: 'user-1',
        provider: OAuthProvider.GOOGLE,
        providerSubject: 'sub-1',
        providerEmail: '  User@Example.Test ',
      },
      em,
    );
    expect(repo.save).toHaveBeenCalledWith(
      {
        userId: 'user-1',
        provider: OAuthProvider.GOOGLE,
        providerSubject: 'sub-1',
        providerEmail: 'user@example.test',
        lastLoginAt: null,
      },
      em,
    );

    await expect(
      service.unlinkAccount('user-1', OAuthProvider.GOOGLE, em),
    ).resolves.toBe(true);
    expect(repo.deleteByUserAndProvider).toHaveBeenCalledWith(
      'user-1',
      OAuthProvider.GOOGLE,
      em,
    );

    await service.removeAllForUser('user-1', em);
    expect(repo.deleteAllForUser).toHaveBeenCalledWith('user-1', em);
  });
});
