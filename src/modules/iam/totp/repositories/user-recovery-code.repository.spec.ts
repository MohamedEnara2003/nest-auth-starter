import { EntityManager, IsNull, Repository } from 'typeorm';
import { UserRecoveryCodeEntity } from '../entities/user-recovery-code.entity.js';
import { UserRecoveryCodeRepository } from './user-recovery-code.repository.js';

describe('UserRecoveryCodeRepository', () => {
  it('consumes a matching unused code atomically and returns false when none match', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ affected: 1 })
      .mockResolvedValueOnce({ affected: 0 });
    const where = vi.fn().mockReturnValue({ execute });
    const set = vi.fn().mockReturnValue({ where });
    const update = vi.fn().mockReturnValue({ set });
    const em = {
      getRepository: vi.fn().mockReturnValue({
        createQueryBuilder: vi.fn().mockReturnValue({ update }),
      }),
    } as unknown as EntityManager;
    const repo = new UserRecoveryCodeRepository({
      target: UserRecoveryCodeEntity,
    } as unknown as Repository<UserRecoveryCodeEntity>);

    const h1 = Buffer.alloc(32, 1);
    const h2 = Buffer.alloc(32, 2);

    await expect(repo.consumeIfUnused('user-1', [h1, h2], em)).resolves.toBe(
      true,
    );
    const setArg = set.mock.calls[0][0] as { usedAt: () => string };
    expect(setArg.usedAt()).toBe('now()');
    expect(where).toHaveBeenCalledWith(
      '"user_id" = :userId AND "used_at" IS NULL AND "code_hash" IN (:...hashes)',
      { userId: 'user-1', hashes: [h1, h2] },
    );

    await expect(repo.consumeIfUnused('user-1', h1, em)).resolves.toBe(false);
    await expect(repo.consumeIfUnused('user-1', [], em)).resolves.toBe(false);
  });

  it('deletes existing codes and inserts replacements atomically in replaceForUser', async () => {
    const execute = vi.fn().mockResolvedValue({});
    const values = vi.fn().mockReturnValue({ execute });
    const into = vi.fn().mockReturnValue({ values });
    const insert = vi.fn().mockReturnValue({ into });
    const deleteFn = vi.fn().mockResolvedValue({ affected: 3 });
    const count = vi.fn().mockResolvedValue(2);

    const scopedRepo = {
      delete: deleteFn,
      count,
      createQueryBuilder: vi.fn().mockReturnValue({ insert }),
    };
    const em = {
      getRepository: vi.fn().mockReturnValue(scopedRepo),
    } as unknown as EntityManager;
    const repo = new UserRecoveryCodeRepository({
      target: UserRecoveryCodeEntity,
    } as unknown as Repository<UserRecoveryCodeEntity>);

    const h1 = Buffer.alloc(32, 3);
    await repo.replaceForUser(
      'user-1',
      [{ codeHash: h1, pepperVersion: 2 }],
      em,
    );

    expect(deleteFn).toHaveBeenCalledWith({ userId: 'user-1' });
    expect(values).toHaveBeenCalledWith([
      { userId: 'user-1', codeHash: h1, pepperVersion: 2, usedAt: null },
    ]);

    await expect(repo.countUnused('user-1', em)).resolves.toBe(2);
    expect(count).toHaveBeenCalledWith({
      where: { userId: 'user-1', usedAt: IsNull() },
    });
  });
});
