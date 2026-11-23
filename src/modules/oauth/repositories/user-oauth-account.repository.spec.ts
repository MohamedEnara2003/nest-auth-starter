import type { EntityManager, Repository } from 'typeorm';
import { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';
import { UserOAuthAccountEntity } from '../entities/user-oauth-account.entity.js';
import { UserOAuthAccountRepository } from './user-oauth-account.repository.js';

describe('UserOAuthAccountRepository', () => {
  const execute = vi.fn().mockResolvedValue({ affected: 1 });
  const where = vi.fn().mockReturnValue({ execute });
  const set = vi.fn().mockReturnValue({ where });
  const update = vi.fn().mockReturnValue({ set });
  const createQueryBuilder = vi.fn().mockReturnValue({ update });
  const deleteFn = vi.fn().mockResolvedValue({ affected: 1 });
  const find = vi.fn().mockResolvedValue([]);
  const findOne = vi.fn().mockResolvedValue(null);
  const count = vi.fn().mockResolvedValue(2);

  const repoMock = {
    target: UserOAuthAccountEntity,
    createQueryBuilder,
    delete: deleteFn,
    find,
    findOne,
    count,
  } as unknown as Repository<UserOAuthAccountEntity>;

  const repository = new UserOAuthAccountRepository(repoMock);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('queries by provider subject, userId ascending, user+provider, and count', async () => {
    await repository.findByProviderSubject(OAuthProvider.GOOGLE, 'sub-1');
    expect(findOne).toHaveBeenCalledWith({
      where: { provider: OAuthProvider.GOOGLE, providerSubject: 'sub-1' },
    });

    await repository.findByUserId('user-1');
    expect(find).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      order: { createdAt: 'ASC' },
    });

    await repository.findByUserAndProvider('user-1', OAuthProvider.GOOGLE);
    expect(findOne).toHaveBeenCalledWith({
      where: { userId: 'user-1', provider: OAuthProvider.GOOGLE },
    });

    await expect(repository.countForUser('user-1')).resolves.toBe(2);
    expect(count).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
  });

  it('touches lastLoginAt and updatedAt explicitly and deletes by user/provider or userId', async () => {
    await repository.touchLastLogin('row-1', '  Test@Example.Test ');
    expect(set).toHaveBeenCalledWith({
      providerEmail: 'test@example.test',
      lastLoginAt: expect.any(Function),
      updatedAt: expect.any(Function),
    });
    expect(where).toHaveBeenCalledWith('"id" = :id', { id: 'row-1' });

    const emRepo = {
      delete: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    const em = {
      getRepository: vi.fn().mockReturnValue(emRepo),
    } as unknown as EntityManager;

    await expect(
      repository.deleteByUserAndProvider('user-1', OAuthProvider.GOOGLE, em),
    ).resolves.toBe(true);
    expect(emRepo.delete).toHaveBeenCalledWith({
      userId: 'user-1',
      provider: OAuthProvider.GOOGLE,
    });

    await repository.deleteAllForUser('user-1', em);
    expect(emRepo.delete).toHaveBeenCalledWith({ userId: 'user-1' });
  });
});
