import { ConfigService } from '@nestjs/config';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { UserCredentialEntity } from '@modules/iam/credentials/entities/user-credential.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { SessionRevocationWriter } from '@modules/iam/sessions/services/session-revocation-writer.service.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import type { EnvConfig } from '@config/env.schema.js';
import type { EntityManager, Repository } from 'typeorm';
import {
  SuperAdminInitializationError,
  SuperAdminInitializer,
} from './super-admin-initializer.service.js';

interface TestUser {
  id: string;
  email: string;
  displayName: string | null;
  emailVerifiedAt: Date | null;
  role: SystemRoleEnum;
  status: UserStatus;
}

describe('SuperAdminInitializer', () => {
  it('creates one verified Super Admin and is idempotent on a repeated run', async () => {
    const harness = createHarness();

    await expect(harness.initializer.run()).resolves.toMatchObject({
      outcome: 'created',
    });
    await expect(harness.initializer.run()).resolves.toMatchObject({
      outcome: 'already_initialized',
    });

    expect(harness.state.user).toMatchObject({
      email: 'root@example.test',
      displayName: 'Root Admin',
      emailVerifiedAt: expect.any(Date),
      role: SystemRoleEnum.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
    });
    expect(harness.state.credentials).toEqual([
      {
        userId: 'created-user-id',
        passwordHash: 'argon2-hash',
        pepperVersion: 2,
      },
    ]);
    expect(harness.hashing.hash).toHaveBeenCalledTimes(1);
  });

  it('promotes an existing account without changing its credentials or profile', async () => {
    const original = {
      id: 'existing-user-id',
      email: 'root@example.test',
      displayName: 'Existing Person',
      emailVerifiedAt: new Date(),
      role: SystemRoleEnum.USER,
      status: UserStatus.ACTIVE,
    } satisfies TestUser;
    const harness = createHarness(original);
    const credential = {
      userId: original.id,
      passwordHash: 'existing-password-hash',
      pepperVersion: 1,
    };
    harness.state.credentials.push(credential);

    await expect(harness.initializer.run()).resolves.toMatchObject({
      outcome: 'promoted',
      userId: original.id,
    });

    expect(harness.state.user).toMatchObject({
      id: original.id,
      email: original.email,
      displayName: original.displayName,
      emailVerifiedAt: original.emailVerifiedAt,
      role: SystemRoleEnum.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
    });
    expect(harness.state.credentials).toEqual([credential]);
    expect(harness.hashing.hash).not.toHaveBeenCalled();
    expect(harness.sessionQueryBuilder.set).toHaveBeenCalledWith(
      expect.objectContaining({
        revokedAt: expect.any(Date),
        revokeReason: SessionRevokeReason.ADMIN_REVOKED,
      }),
    );
    expect(harness.sessionRevocationWriter.revokeMany).toHaveBeenCalledWith([
      'active-session-id',
    ]);
  });

  it('does not rewrite an existing Super Admin', async () => {
    const harness = createHarness({
      id: 'existing-user-id',
      email: 'root@example.test',
      displayName: 'Root Admin',
      emailVerifiedAt: new Date(),
      role: SystemRoleEnum.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
    });

    await expect(harness.initializer.run()).resolves.toMatchObject({
      outcome: 'already_initialized',
    });

    expect(harness.userRepository.update).not.toHaveBeenCalled();
    expect(harness.hashing.hash).not.toHaveBeenCalled();
    expect(harness.sessionRevocationWriter.revokeMany).not.toHaveBeenCalled();
  });

  it('rejects missing bootstrap values before hashing or database writes', async () => {
    const harness = createHarness(undefined, {
      SUPER_ADMIN_PASS: undefined,
    });

    await expect(harness.initializer.run()).rejects.toBeInstanceOf(
      SuperAdminInitializationError,
    );
    await expect(harness.initializer.run()).rejects.toThrow('SUPER_ADMIN_PASS');
    expect(harness.hashing.hash).not.toHaveBeenCalled();
    expect(harness.transactions.runInTransaction).not.toHaveBeenCalled();
  });

  it('propagates hashing failures before opening a database transaction', async () => {
    const failure = new Error('hash unavailable');
    const harness = createHarness(undefined, {}, failure);

    await expect(harness.initializer.run()).rejects.toBe(failure);
    expect(harness.transactions.runInTransaction).not.toHaveBeenCalled();
  });
});

function createHarness(
  initialUser?: TestUser,
  envOverrides: Record<string, string | undefined> = {},
  hashFailure?: Error,
) {
  const state: {
    user: TestUser | undefined;
    credentials: Array<Partial<UserCredentialEntity>>;
  } = {
    user: initialUser,
    credentials: [],
  };

  const userRepository = {
    exists: vi.fn(async () => state.user !== undefined),
    findOneBy: vi.fn(async () => state.user ?? null),
    findOne: vi.fn(async () => state.user ?? null),
    create: vi.fn((data: Partial<UserEntity>) => data as UserEntity),
    save: vi.fn(async (user: Partial<UserEntity>) => {
      if (!state.user) {
        state.user = {
          ...user,
          id: 'created-user-id',
        } as TestUser;
      } else {
        Object.assign(state.user, user);
      }
      return state.user;
    }),
    update: vi.fn(
      async (_criteria: { id: string }, update: Partial<UserEntity>) => {
        if (state.user) Object.assign(state.user, update);
        return { affected: state.user ? 1 : 0 };
      },
    ),
  };

  const credentialRepository = {
    insert: vi.fn(async (credential: Partial<UserCredentialEntity>) => {
      state.credentials.push(credential);
      return { identifiers: [{ userId: credential.userId }] };
    }),
    save: vi.fn(async (credential: Partial<UserCredentialEntity>) => {
      state.credentials.push(credential);
      return credential;
    }),
  };
  const sessionQueryBuilder = {
    update: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    returning: vi.fn().mockReturnThis(),
    execute: vi.fn().mockResolvedValue({
      raw: [{ id: 'active-session-id' }],
    }),
  };
  const sessionRepository = {
    createQueryBuilder: vi.fn(() => sessionQueryBuilder),
  };

  const entityManager = {
    query: vi.fn().mockResolvedValue([]),
    getRepository: vi.fn((target: unknown) => {
      if (target === UserEntity) return userRepository;
      if (target === UserCredentialEntity) return credentialRepository;
      return sessionRepository;
    }),
  } as unknown as EntityManager;
  const transactions = {
    runInTransaction: vi.fn(
      async (work: (manager: EntityManager) => Promise<unknown>) =>
        work(entityManager),
    ),
  } as unknown as TransactionService;
  const hashing = {
    hash: vi.fn(async () => {
      if (hashFailure) throw hashFailure;
      return {
        hash: 'argon2-hash',
        pepperVersion: 2,
      };
    }),
  } as unknown as HashingService;
  const env: Record<string, string | undefined> = {
    SUPER_ADMIN_EMAIL: ' Root@Example.Test ',
    SUPER_ADMIN_PASS: 'StrongPass-123!',
    SUPER_ADMIN_NAME: ' Root Admin ',
    ...envOverrides,
  };
  const config = {
    get: vi.fn((key: string) => env[key]),
  } as unknown as ConfigService<EnvConfig, true>;
  const sessionRevocationWriter = {
    revokeMany: vi.fn().mockResolvedValue(undefined),
  } as unknown as SessionRevocationWriter;

  const initializer = new SuperAdminInitializer(
    config,
    userRepository as unknown as Repository<UserEntity>,
    transactions,
    hashing,
    sessionRevocationWriter,
  );

  return {
    initializer,
    state,
    userRepository,
    sessionQueryBuilder,
    transactions,
    hashing,
    sessionRevocationWriter,
  };
}
