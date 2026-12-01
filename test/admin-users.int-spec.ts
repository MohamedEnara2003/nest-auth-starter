import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { DeviceTypeEnum } from '@common/enums/device.enum.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { configureApp, createFastifyAdapter } from '../src/app.bootstrap.js';
import { validateEnv } from '../src/config/env.schema.js';
import { getDataSourceOptions } from '@infrastructure/database/data-source.js';
import { CustomJwtService } from '@infrastructure/jwt/custom-jwt.service.js';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { AuthSessionIssuer } from '@modules/iam/auth/services/auth-session-issuer.service.js';
import { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { flushAuditEvents } from './helpers/flush-audit-events.js';
import { resetAuditLogs } from './helpers/reset-audit-logs.js';

interface RedisCleanupClient {
  del(...keys: string[]): Promise<number>;
}

describe('Admin users HTTP integration (migration-backed)', () => {
  let app: NestFastifyApplication;
  let config: ConfigService;
  let dataSource: DataSource;
  let redis: RedisCleanupClient;
  let jwt: CustomJwtService;
  let authState: AuthStateService;
  let authSessionIssuer: AuthSessionIssuer;
  let appUrl: string;
  let cookieName: string;
  const createdUserIds: string[] = [];
  const createdSessionIds: string[] = [];
  const originalEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    const env = validateEnv(process.env);
    for (const [key, value] of Object.entries({
      THROTTLE_SHORT_LIMIT: '1000',
      THROTTLE_DEFAULT_LIMIT: '1000',
    })) {
      originalEnv[key] = process.env[key];
      process.env[key] = value;
    }

    const migrationDataSource = new DataSource({
      ...getDataSourceOptions(process.env.DB_URL),
      dropSchema: true,
    });
    await migrationDataSource.initialize();
    try {
      await migrationDataSource.runMigrations();
    } finally {
      await migrationDataSource.destroy();
    }

    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      createFastifyAdapter(env),
    );
    await configureApp(app, env);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    config = app.get(ConfigService);
    dataSource = app.get(DataSource);
    redis = app.get<RedisCleanupClient>(REDIS_CLIENT);
    jwt = app.get(CustomJwtService);
    authState = app.get(AuthStateService);
    authSessionIssuer = app.get(AuthSessionIssuer);
    appUrl = config.getOrThrow<string>('APP_URL');
    cookieName = config.getOrThrow<string>('COOKIE_NAME');
  }, 30_000);

  afterEach(async () => {
    await flushAuditEvents(app);

    for (const sessionId of createdSessionIds.splice(0)) {
      await authState.deleteActive(sessionId);
      await redis.del(`auth:revoked:{${sessionId}}`);
    }

    const sessionRepo = dataSource.getRepository(UserSessionEntity);
    for (const userId of createdUserIds.splice(0)) {
      const sessions = await sessionRepo.find({ where: { userId } });
      for (const session of sessions) {
        await authState.deleteActive(session.id);
        await redis.del(`auth:revoked:{${session.id}}`);
      }
      await sessionRepo.delete({ userId });
      await dataSource.getRepository(UserEntity).delete({ id: userId });
    }

    await resetAuditLogs(dataSource);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  async function seedUser(
    role: SystemRoleEnum,
    email = `admin-users-${randomUUID()}@example.test`,
  ): Promise<UserEntity> {
    const repo = dataSource.getRepository(UserEntity);
    const user = await repo.save(
      repo.create({
        email,
        displayName: `Test ${role}`,
        role,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        locale: SupportedLanguage.EN,
      }),
    );
    createdUserIds.push(user.id);
    return user;
  }

  async function issueBearerToken(
    user: UserEntity,
  ): Promise<{ accessToken: string; sessionId: string }> {
    const sessionId = randomUUID();
    createdSessionIds.push(sessionId);
    const issued = await jwt.issueAccessToken({
      userId: user.id,
      sessionId,
      role: user.role,
    });
    await authState.setActiveJtiUnlessRevoked(sessionId, issued.jti, 600);
    return { accessToken: issued.token, sessionId };
  }

  it('prevents admins from escalating roles, mutating peer admins, or mutating themselves', async () => {
    const admin = await seedUser(SystemRoleEnum.ADMIN);
    const otherAdmin = await seedUser(SystemRoleEnum.ADMIN);
    const superAdmin = await seedUser(SystemRoleEnum.SUPER_ADMIN);
    const adminToken = await issueBearerToken(admin);
    const superAdminToken = await issueBearerToken(superAdmin);

    await request(app.getHttpServer())
      .post('/api/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken.accessToken}`)
      .send({
        email: `escalation-${randomUUID()}@example.test`,
        password: 'Str0ng!Pass#2026',
        role: SystemRoleEnum.ADMIN,
      })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${otherAdmin.id}`)
      .set('Authorization', `Bearer ${adminToken.accessToken}`)
      .send({ status: UserStatus.SUSPENDED })
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/api/v1/admin/users/${otherAdmin.id}`)
      .set('Authorization', `Bearer ${adminToken.accessToken}`)
      .expect(403);

    const selfMutation = await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${superAdmin.id}`)
      .set('Authorization', `Bearer ${superAdminToken.accessToken}`)
      .send({ role: SystemRoleEnum.USER })
      .expect(403);
    expect(selfMutation.body.errorCode).toBe(ErrorCode.AUTHZ_FORBIDDEN);
  });

  it('immediately invalidates access and refresh tokens after admin role demotion', async () => {
    const superAdmin = await seedUser(SystemRoleEnum.SUPER_ADMIN);
    const admin = await seedUser(SystemRoleEnum.ADMIN);
    const superAdminToken = await issueBearerToken(superAdmin);
    const issued = await dataSource.transaction((entityManager) =>
      authSessionIssuer.createSessionWithin(
        entityManager,
        { id: admin.id, role: admin.role },
        {
          ipAddress: '127.0.0.1',
          userAgent: 'AdminUsersIntegrationTest/1.0',
          browser: 'test',
          operatingSystem: 'test',
          deviceType: DeviceTypeEnum.UNKNOWN,
        },
      ),
    );
    createdSessionIds.push(issued.sessionId);
    await authState.setActiveJtiUnlessRevoked(
      issued.sessionId,
      issued.accessToken.jti,
      600,
    );

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${admin.id}`)
      .set('Authorization', `Bearer ${superAdminToken.accessToken}`)
      .send({ role: SystemRoleEnum.USER })
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${issued.accessToken.token}`)
      .expect(401);

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Origin', appUrl)
      .set('Cookie', `${cookieName}=${issued.refreshToken}`)
      .expect(401);
  });

  it('returns correct offset pagination metadata and matches SQL wildcards literally', async () => {
    const admin = await seedUser(SystemRoleEnum.SUPER_ADMIN);
    const adminToken = await issueBearerToken(admin);
    const marker = `phase4page${randomUUID().replaceAll('-', '')}`;
    const pageUsers = await Promise.all(
      [1, 2, 3].map((index) =>
        seedUser(SystemRoleEnum.USER, `${marker}${index}@example.test`),
      ),
    );

    const firstPage = await request(app.getHttpServer())
      .get('/api/v1/admin/users')
      .query({ search: marker, page: 1, limit: 2, sortBy: 'email', sortOrder: 'ASC' })
      .set('Authorization', `Bearer ${adminToken.accessToken}`)
      .expect(200);
    expect(firstPage.body.data).toHaveLength(2);
    expect(firstPage.body.meta).toMatchObject({
      paginationType: 'offset',
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    });

    const secondPage = await request(app.getHttpServer())
      .get('/api/v1/admin/users')
      .query({ search: marker, page: 2, limit: 2, sortBy: 'email', sortOrder: 'ASC' })
      .set('Authorization', `Bearer ${adminToken.accessToken}`)
      .expect(200);
    expect(secondPage.body.data).toHaveLength(1);
    expect(secondPage.body.data[0].id).toBe(pageUsers[2].id);
    expect(secondPage.body.meta.hasPreviousPage).toBe(true);

    const wildcardUser = await seedUser(
      SystemRoleEnum.USER,
      `a_b%c-${randomUUID().replaceAll('-', '')}@example.test`,
    );
    for (const search of ['%', '_']) {
      const response = await request(app.getHttpServer())
        .get('/api/v1/admin/users')
        .query({ search, role: SystemRoleEnum.USER })
        .set('Authorization', `Bearer ${adminToken.accessToken}`)
        .expect(200);
      expect(response.body.data.map((user: { id: string }) => user.id)).toEqual([
        wildcardUser.id,
      ]);
    }
  });
});
