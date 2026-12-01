import { randomBytes, randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import type { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { AppLogger } from '@common/logger/logger.service.js';
import { CommonModule } from '@common/common.module.js';
import { DeviceTypeEnum } from '@common/enums/device.enum.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import { ConfigModule } from '@config/config.module.js';
import { CookieModule } from '@infrastructure/cookies/cookie.module.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { CustomJwtModule } from '@infrastructure/jwt/custom-jwt.module.js';
import { QUEUE_NAMES } from '@infrastructure/queue/queue.constants.js';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import { AuthModule } from '@modules/iam/auth/auth.module.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { SessionMaintenanceService } from '@modules/iam/sessions/services/session-maintenance.service.js';
import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { UsersService } from '@modules/iam/users/users.service.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';

@Global()
@Module({
  providers: [
    {
      provide: getQueueToken(QUEUE_NAMES.MAIL),
      useValue: { add: vi.fn() },
    },
  ],
  exports: [getQueueToken(QUEUE_NAMES.MAIL)],
})
class TestMailQueueModule {}

describe('Session ownership and cleanup integration', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let usersService: UsersService;
  let sessionsService: SessionsService;
  let sessionMaintenance: SessionMaintenanceService;
  let authState: AuthStateService;
  let redis: Redis;
  let pepper: PepperService;
  const createdUserIds: string[] = [];

  const deviceInfo: IDeviceInfo = {
    userAgent: 'session-integration-browser/1.0',
    ipAddress: '127.0.0.1',
    browser: 'integration-browser',
    operatingSystem: 'test-os',
    deviceType: DeviceTypeEnum.DESKTOP,
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule,
        EventEmitterModule.forRoot(),
        CommonModule,
        CustomJwtModule,
        CookieModule,
        TestMailQueueModule,
        AuthModule,
      ],
    }).compile();
    dataSource = moduleRef.get(DataSource);
    await dataSource.synchronize();
    redis = moduleRef.get<Redis>(REDIS_CLIENT);
    await redis.ping();
    usersService = moduleRef.get(UsersService);
    sessionsService = moduleRef.get(SessionsService);
    sessionMaintenance = moduleRef.get(SessionMaintenanceService);
    authState = moduleRef.get(AuthStateService);
    pepper = moduleRef.get(PepperService);
  }, 30_000);

  afterEach(async () => {
    for (const userId of createdUserIds.splice(0)) {
      const sessions = await dataSource
        .getRepository(UserSessionEntity)
        .find({ where: { userId } });
      for (const session of sessions) {
        await authState.deleteActive(session.id);
        await redis.del(`auth:revoked:{${session.id}}`);
      }
      await dataSource.getRepository(UserEntity).delete({ id: userId });
    }
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  async function createUser(): Promise<UserEntity> {
    const user = await usersService.createUser(
      {
        email: `session-${randomUUID()}@example.test`,
        displayName: 'Session Integration User',
        locale: SupportedLanguage.EN,
      },
      dataSource.manager,
    );
    createdUserIds.push(user.id);
    return user;
  }

  async function createSession(userId: string): Promise<UserSessionEntity> {
    const secret = randomBytes(32).toString('base64url');
    const refreshHash = pepper.hash(HashPurpose.REFRESH_TOKEN, secret);
    const now = Date.now();
    return sessionsService.createSession(
      {
        userId,
        refreshTokenHash: refreshHash.hash,
        refreshTokenLocator: randomBytes(16).toString('base64url'),
        pepperVersion: refreshHash.version,
        expiresAt: new Date(now + 7 * 86400_000),
        absoluteExpiresAt: new Date(now + 30 * 86400_000),
        deviceInfo,
      },
      dataSource.manager,
    );
  }

  it('does not revoke another user’s session by id', async () => {
    const owner = await createUser();
    const otherUser = await createUser();
    const ownedSession = await createSession(owner.id);
    const otherSession = await createSession(otherUser.id);

    await expect(
      sessionsService.revokeSessionForUser(
        otherSession.id,
        owner.id,
        SessionRevokeReason.LOGOUT,
      ),
    ).resolves.toBe(false);
    expect(
      (
        await dataSource
          .getRepository(UserSessionEntity)
          .findOneByOrFail({ id: otherSession.id })
      ).revokedAt,
    ).toBeNull();

    await expect(
      sessionsService.revokeSessionForUser(
        ownedSession.id,
        owner.id,
        SessionRevokeReason.LOGOUT,
      ),
    ).resolves.toBe(true);
    expect(
      (
        await dataSource
          .getRepository(UserSessionEntity)
          .findOneByOrFail({ id: ownedSession.id })
      ).revokedAt,
    ).toBeInstanceOf(Date);
  });

  it('keeps logout-all DB-first, user-scoped, resilient to partial Redis failures, and idempotent', async () => {
    const owner = await createUser();
    const otherUser = await createUser();
    const ownerSessionA = await createSession(owner.id);
    const ownerSessionB = await createSession(owner.id);
    const otherSession = await createSession(otherUser.id);
    for (const session of [ownerSessionA, ownerSessionB, otherSession]) {
      await authState.setActiveJtiUnlessRevoked(
        session.id,
        `jti-${session.id}`,
        300,
      );
    }

    const originalDelete = authState.deleteActive.bind(authState);
    const loggerSpy = vi
      .spyOn(AppLogger.prototype, 'error')
      .mockImplementation(() => undefined);
    const redisSpy = vi
      .spyOn(authState, 'deleteActive')
      .mockImplementation(async (sessionId) => {
        if (sessionId === ownerSessionA.id) {
          throw new Error('forced partial Redis failure');
        }
        await originalDelete(sessionId);
      });

    try {
      await expect(
        sessionsService.revokeAllForUser(owner.id),
      ).resolves.toBeUndefined();
      const afterFirstCall = await dataSource
        .getRepository(UserSessionEntity)
        .findBy([{ id: ownerSessionA.id }, { id: ownerSessionB.id }]);
      expect(afterFirstCall).toHaveLength(2);
      expect(
        afterFirstCall.every(({ revokedAt }) => revokedAt instanceof Date),
      ).toBe(true);
      expect(
        (
          await dataSource
            .getRepository(UserSessionEntity)
            .findOneByOrFail({ id: otherSession.id })
        ).revokedAt,
      ).toBeNull();
      expect(await authState.getActiveJti(ownerSessionA.id)).toBe(
        `jti-${ownerSessionA.id}`,
      );
      expect(await authState.getActiveJti(ownerSessionB.id)).toBeNull();
      expect(
        redisSpy.mock.calls.filter(([id]) => id === ownerSessionA.id),
      ).toHaveLength(3);
      expect(loggerSpy).toHaveBeenCalledWith(
        expect.stringContaining('access will expire naturally'),
        expect.any(String),
        expect.objectContaining({
          sessionId: ownerSessionA.id,
          attempts: 3,
        }),
      );

      const firstRevokedAt = afterFirstCall[0].revokedAt?.getTime();
      const callsBeforeSecondLogout = redisSpy.mock.calls.length;
      await sessionsService.revokeAllForUser(owner.id);
      expect(redisSpy).toHaveBeenCalledTimes(callsBeforeSecondLogout);
      const afterSecondCall = await dataSource
        .getRepository(UserSessionEntity)
        .findBy([{ id: ownerSessionA.id }, { id: ownerSessionB.id }]);
      expect(
        afterSecondCall.map(({ revokedAt }) => revokedAt?.getTime()),
      ).toContain(firstRevokedAt);
    } finally {
      redisSpy.mockRestore();
      loggerSpy.mockRestore();
    }
  });

  it('deletes only expired or old-revoked sessions and preserves live DB and Redis state', async () => {
    const user = await createUser();
    const expired = await createSession(user.id);
    const revoked = await createSession(user.id);
    const live = await createSession(user.id);
    const now = Date.now();
    await dataSource.query(
      'UPDATE user_sessions SET created_at = $1, expires_at = $2 WHERE id = $3',
      [
        new Date(now - 60 * 86400_000),
        new Date(now - 45 * 86400_000),
        expired.id,
      ],
    );
    await dataSource.query(
      'UPDATE user_sessions SET revoked_at = $1, revoke_reason = $2 WHERE id = $3',
      [new Date(now - 45 * 86400_000), SessionRevokeReason.LOGOUT, revoked.id],
    );

    for (const session of [expired, revoked, live]) {
      await authState.setActiveJtiUnlessRevoked(
        session.id,
        `jti-${session.id}`,
        300,
      );
    }

    await sessionMaintenance.cleanupExpiredSessions();

    const repository = dataSource.getRepository(UserSessionEntity);
    expect(await repository.findOneBy({ id: expired.id })).toBeNull();
    expect(await repository.findOneBy({ id: revoked.id })).toBeNull();
    expect(await repository.findOneBy({ id: live.id })).not.toBeNull();
    expect(await authState.getActiveJti(expired.id)).toBeNull();
    expect(await authState.getActiveJti(revoked.id)).toBeNull();
    expect(await authState.getActiveJti(live.id)).toBe(`jti-${live.id}`);
    await redis.del(
      `auth:revoked:{${expired.id}}`,
      `auth:revoked:{${revoked.id}}`,
    );
  });
});
