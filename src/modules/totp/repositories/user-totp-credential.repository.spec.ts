import { EntityManager, Repository } from 'typeorm';
import { UserTotpCredentialEntity } from '../entities/user-totp-credential.entity.js';
import { UserTotpCredentialRepository } from './user-totp-credential.repository.js';

describe('UserTotpCredentialRepository', () => {
  it('updates last_used_step and bumps updated_at via now() conditionally', async () => {
    const execute = vi.fn().mockResolvedValue({ affected: 1 });
    const where = vi.fn().mockReturnValue({ execute });
    const set = vi.fn().mockReturnValue({ where });
    const update = vi.fn().mockReturnValue({ set });
    const qb = { update };

    const scopedRepo = {
      createQueryBuilder: vi.fn().mockReturnValue(qb),
    };
    const em = {
      getRepository: vi.fn().mockReturnValue(scopedRepo),
    } as unknown as EntityManager;
    const baseRepo = {
      target: UserTotpCredentialEntity,
    } as unknown as Repository<UserTotpCredentialEntity>;

    const repo = new UserTotpCredentialRepository(baseRepo);
    const updated = await repo.updateLastUsedStepIfNewer('user-1', 100, null, em);

    expect(updated).toBe(true);
    const setArg = set.mock.calls[0][0] as {
      lastUsedStep: string;
      updatedAt: () => string;
      encryptedSecret?: Buffer;
      keyVersion?: number;
    };
    expect(setArg.lastUsedStep).toBe('100');
    expect(setArg.updatedAt()).toBe('now()');
    expect(setArg.encryptedSecret).toBeUndefined();
    expect(setArg.keyVersion).toBeUndefined();
    expect(where).toHaveBeenCalledWith(
      '"user_id" = :userId AND ("last_used_step" IS NULL OR "last_used_step" < :step)',
      { userId: 'user-1', step: '100' },
    );
  });

  it('includes encryptedSecret and keyVersion and sets updated_at when re-encrypting', async () => {
    const execute = vi.fn().mockResolvedValue({ affected: 1 });
    const where = vi.fn().mockReturnValue({ execute });
    const set = vi.fn().mockReturnValue({ where });
    const update = vi.fn().mockReturnValue({ set });
    const scopedRepo = {
      createQueryBuilder: vi.fn().mockReturnValue({ update }),
    };
    const em = {
      getRepository: vi.fn().mockReturnValue(scopedRepo),
    } as unknown as EntityManager;
    const repo = new UserTotpCredentialRepository({
      target: UserTotpCredentialEntity,
    } as unknown as Repository<UserTotpCredentialEntity>);

    const newSecret = Buffer.alloc(44, 7);
    const updated = await repo.updateLastUsedStepIfNewer(
      'user-1',
      101,
      { encryptedSecret: newSecret, keyVersion: 2 },
      em,
    );

    expect(updated).toBe(true);
    const setArg = set.mock.calls[0][0] as {
      lastUsedStep: string;
      updatedAt: () => string;
      encryptedSecret: Buffer;
      keyVersion: number;
    };
    expect(setArg.lastUsedStep).toBe('101');
    expect(setArg.updatedAt()).toBe('now()');
    expect(setArg.encryptedSecret).toBe(newSecret);
    expect(setArg.keyVersion).toBe(2);
  });

  it('returns false when no row is updated and rejects invalid steps', async () => {
    const execute = vi.fn().mockResolvedValue({ affected: 0 });
    const where = vi.fn().mockReturnValue({ execute });
    const set = vi.fn().mockReturnValue({ where });
    const update = vi.fn().mockReturnValue({ set });
    const em = {
      getRepository: vi.fn().mockReturnValue({
        createQueryBuilder: vi.fn().mockReturnValue({ update }),
      }),
    } as unknown as EntityManager;
    const repo = new UserTotpCredentialRepository({
      target: UserTotpCredentialEntity,
    } as unknown as Repository<UserTotpCredentialEntity>);

    await expect(
      repo.updateLastUsedStepIfNewer('user-1', 100, null, em),
    ).resolves.toBe(false);
    await expect(
      repo.updateLastUsedStepIfNewer('user-1', -1, null, em),
    ).rejects.toThrow('Invalid TOTP time step');
  });
});
