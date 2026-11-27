import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { UserCredentialEntity } from '@modules/iam/credentials/entities/user-credential.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import type { Redis } from 'ioredis';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { SuperAdminInitializer } from '../src/scripts/super-admin/super-admin-initializer.service.js';

describe('Super Admin initialization integration', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let initializer: SuperAdminInitializer;
  let hashing: HashingService;
  let email: string;
  let promotedEmail: string;
  let config: ConfigService;
  let promotedSessionId: string | undefined;
  const originalEnvironment: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const key of [
      'SUPER_ADMIN_EMAIL',
      'SUPER_ADMIN_PASS',
      'SUPER_ADMIN_NAME',
    ]) {
      originalEnvironment[key] = process.env[key];
    }
    email = `bootstrap-${randomUUID()}@example.test`;
    promotedEmail = `promoted-${randomUUID()}@example.test`;
    Object.assign(process.env, {
      SUPER_ADMIN_EMAIL: email,
      SUPER_ADMIN_PASS: 'StrongPass-123!',
      SUPER_ADMIN_NAME: 'Bootstrap Admin',
    });

    const { SuperAdminInitializationModule } =
      await import('../src/scripts/super-admin/super-admin-initialization.module.js');
    moduleRef = await Test.createTestingModule({
      imports: [SuperAdminInitializationModule],
    }).compile();
    await moduleRef.init();

    dataSource = moduleRef.get(DataSource);
    await dataSource.synchronize();
    initializer = moduleRef.get(SuperAdminInitializer);
    hashing = moduleRef.get(HashingService);
    config = moduleRef.get(ConfigService);
  }, 30_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource
        .getRepository(UserEntity)
        .delete([{ email }, { email: promotedEmail }]);
    }
    if (promotedSessionId && moduleRef) {
      const redis = moduleRef.get<Redis>(REDIS_CLIENT);
      await redis.del(
        `auth:revoked:{${promotedSessionId}}`,
        `auth:at:{${promotedSessionId}}`,
      );
    }
    await moduleRef?.close();
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it('rolls back the user insert if the credential insert fails', async () => {
    const hashSpy = vi
      .spyOn(hashing, 'hash')
      .mockResolvedValue({ hash: 'short', pepperVersion: 1 });
    try {
      await expect(initializer.run()).rejects.toThrow();
    } finally {
      hashSpy.mockRestore();
    }

    await expect(
      dataSource.getRepository(UserEntity).findOneBy({ email }),
    ).resolves.toBeNull();
  });

  it('persists one Super Admin and a verifiable password credential across repeated runs', async () => {
    const results = await Promise.all([initializer.run(), initializer.run()]);
    expect(results.map(({ outcome }) => outcome).sort()).toEqual([
      'already_initialized',
      'created',
    ]);
    await expect(initializer.run()).resolves.toMatchObject({
      outcome: 'already_initialized',
    });

    const user = await dataSource.getRepository(UserEntity).findOneByOrFail({
      email,
    });
    const credential = await dataSource
      .getRepository(UserCredentialEntity)
      .findOneByOrFail({ userId: user.id });

    expect(user.role).toBe(SystemRoleEnum.SUPER_ADMIN);
    expect(user.emailVerifiedAt).toBeInstanceOf(Date);
    await expect(
      hashing.verify(
        'StrongPass-123!',
        credential.passwordHash,
        credential.pepperVersion,
      ),
    ).resolves.toBe(true);
    await expect(
      dataSource.getRepository(UserEntity).countBy({ email }),
    ).resolves.toBe(1);
  }, 30_000);

  it('revokes existing sessions with a consistent reason when promoting a user', async () => {
    const user = await dataSource.getRepository(UserEntity).save({
      email: promotedEmail,
      displayName: 'Existing Admin',
      emailVerifiedAt: new Date(),
      role: SystemRoleEnum.USER,
      status: UserStatus.ACTIVE,
    });
    const now = new Date();
    const session = await dataSource.getRepository(UserSessionEntity).save({
      userId: user.id,
      refreshTokenHash: Buffer.alloc(32, 1),
      refreshTokenLocator: `bootstrap-${randomUUID()}`,
      pepperVersion: 1,
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
      absoluteExpiresAt: new Date(now.getTime() + 2 * 60 * 60 * 1000),
    });
    promotedSessionId = session.id;
    config.set('SUPER_ADMIN_EMAIL', promotedEmail);

    await expect(initializer.run()).resolves.toMatchObject({
      outcome: 'promoted',
      userId: user.id,
    });

    const savedSession = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: session.id });
    expect(savedSession.revokedAt).toBeInstanceOf(Date);
    expect(savedSession.revokeReason).toBe(SessionRevokeReason.ADMIN_REVOKED);

    const redis = moduleRef.get<Redis>(REDIS_CLIENT);
    await expect(
      redis.exists(`auth:revoked:{${session.id}}`),
    ).resolves.toBe(1);
    await expect(redis.exists(`auth:at:{${session.id}}`)).resolves.toBe(0);
  });
});
