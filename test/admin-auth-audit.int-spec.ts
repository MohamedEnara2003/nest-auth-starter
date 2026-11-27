import { randomUUID } from 'node:crypto';
import fastifyCookie from '@fastify/cookie';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import type { FastifyInstance } from 'fastify';
import type Redis from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { installRequestContextHook } from '@common/http/request-context.hook.js';
import { RequestContextService } from '@common/context/request-context.service.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { installAuthNoStoreHook } from '@common/http/auth-no-store.hook.js';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { getDataSourceOptions } from '@infrastructure/database/data-source.js';
import { CustomJwtService } from '@infrastructure/jwt/custom-jwt.service.js';
import { QUEUE_NAMES } from '@infrastructure/queue/queue.constants.js';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { AuthAuditLogEntity } from '@modules/iam/auth-audit/entities/auth-audit-log.entity.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditLogRepository } from '@modules/iam/auth-audit/repositories/auth-audit-log.repository.js';
import { UserCredentialEntity } from '@modules/iam/credentials/entities/user-credential.entity.js';
import { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { flushAuditEvents } from './helpers/flush-audit-events.js';
import { resetAuditLogs } from './helpers/reset-audit-logs.js';

async function clearThrottlerKeys(redis: Redis): Promise<void> {
  const keys: string[] = [];
  let cursor = '0';
  do {
    const [nextCursor, batch] = await redis.scan(
      cursor,
      'MATCH',
      'throttler:*',
      'COUNT',
      100,
    );
    cursor = nextCursor;
    keys.push(...batch);
  } while (cursor !== '0');
  if (keys.length > 0) await redis.del(...keys);
}

describe('Admin Auth Audit HTTP integration (migration-backed)', () => {
  let app: NestFastifyApplication;
  let config: ConfigService;
  let dataSource: DataSource;
  let redis: Redis;
  let jwt: CustomJwtService;
  let authState: AuthStateService;
  let hashing: HashingService;
  let auditRepo: AuthAuditLogRepository;
  let appUrl: string;
  const createdUserIds: string[] = [];
  const createdSessionIds: string[] = [];
  const originalEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    const envOverrides: Record<string, string> = {
      THROTTLE_SHORT_LIMIT: '1000',
      THROTTLE_DEFAULT_LIMIT: '1000',
    };
    for (const [key, value] of Object.entries(envOverrides)) {
      originalEnv[key] = process.env[key];
      process.env[key] = value;
    }

    // Build schema strictly from PostgreSQL migrations (including immutability triggers)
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

    const queue = moduleRef.get<Queue>(getQueueToken(QUEUE_NAMES.MAIL));
    vi.spyOn(queue, 'add').mockResolvedValue({ id: 'mail-job-1' } as never);

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({ trustProxy: true }),
    );
    config = app.get(ConfigService);
    appUrl = config.getOrThrow<string>('APP_URL');

    await app.register(fastifyCookie, {
      secret: config.getOrThrow<string>('COOKIE_SECRET'),
    });
    installRequestContextHook(
      app.getHttpAdapter().getInstance() as FastifyInstance,
      app.get(RequestContextService),
    );
    app.setGlobalPrefix('api/v1');
    installAuthNoStoreHook(
      app.getHttpAdapter().getInstance() as FastifyInstance,
    );

    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    dataSource = app.get(DataSource);
    redis = app.get<Redis>(REDIS_CLIENT);
    jwt = app.get(CustomJwtService);
    authState = app.get(AuthStateService);
    hashing = app.get(HashingService);
    auditRepo = app.get(AuthAuditLogRepository);

    await clearThrottlerKeys(redis);
  }, 30_000);

  afterEach(async () => {
    await flushAuditEvents(app);

    for (const sessionId of createdSessionIds.splice(0)) {
      await authState.deleteActive(sessionId);
      await redis.del(`auth:revoked:{${sessionId}}`);
    }

    const sessionRepo = dataSource.getRepository(UserSessionEntity);
    const userRepo = dataSource.getRepository(UserEntity);
    for (const userId of createdUserIds.splice(0)) {
      const sessions = await sessionRepo.find({ where: { userId } });
      for (const session of sessions) {
        await authState.deleteActive(session.id);
        await redis.del(`auth:revoked:{${session.id}}`);
      }
      await userRepo.delete({ id: userId });
    }

    await resetAuditLogs(dataSource);
    await clearThrottlerKeys(redis);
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

  async function seedUserWithToken(role: SystemRoleEnum): Promise<{
    user: UserEntity;
    accessToken: string;
    password: string;
  }> {
    const email = `admin-audit-${role}-${randomUUID()}@example.test`;
    const password = 'StrongPassword!12345';
    const userRepo = dataSource.getRepository(UserEntity);
    const credentialRepo = dataSource.getRepository(UserCredentialEntity);

    const user = await userRepo.save(
      userRepo.create({
        email,
        displayName: `Test ${role}`,
        role,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        locale: 'en',
      }),
    );
    createdUserIds.push(user.id);

    const passwordHash = await hashing.hash(password);
    await credentialRepo.save(
      credentialRepo.create({
        userId: user.id,
        passwordHash: passwordHash.hash,
        pepperVersion: passwordHash.pepperVersion,
      }),
    );

    const sessionId = randomUUID();
    createdSessionIds.push(sessionId);
    const issued = await jwt.issueAccessToken({
      userId: user.id,
      sessionId,
      role,
    });
    await authState.setActiveJtiUnlessRevoked(sessionId, issued.jti, 600);

    return { user, accessToken: issued.token, password };
  }

  it('enforces 401/403/200 on GET /api/v1/admin/auth-audit, sets Cache-Control: no-store, and omits identifierHash/pepperVersion', async () => {
    const regularUser = await seedUserWithToken(SystemRoleEnum.USER);
    const adminUser = await seedUserWithToken(SystemRoleEnum.ADMIN);
    const superAdminUser = await seedUserWithToken(SystemRoleEnum.SUPER_ADMIN);

    const seededLog = await auditRepo.append({
      eventType: AuthAuditEventType.LOGIN_FAILED,
      outcome: AuthAuditOutcome.FAILURE,
      severity: AuthAuditSeverity.WARN,
      userId: regularUser.user.id,
      actorId: null,
      sessionId: null,
      requestId: randomUUID(),
      ipAddress: '203.0.113.25',
      userAgent: 'AdminAuditTest/1.0',
      deviceId: 'dev-1',
      identifierHash: Buffer.alloc(32, 0xaa),
      pepperVersion: 1,
      failureReason: 'invalid_credentials',
      metadata: { attempt: 1 },
    });

    // Anonymous -> 401
    await request(app.getHttpServer())
      .get('/api/v1/admin/auth-audit')
      .expect(401);

    // Regular USER -> 403
    const forbiddenRes = await request(app.getHttpServer())
      .get('/api/v1/admin/auth-audit')
      .set('Authorization', `Bearer ${regularUser.accessToken}`)
      .expect(403);
    expect(forbiddenRes.body.errorCode).toBe(ErrorCode.AUTHZ_FORBIDDEN);

    // ADMIN -> 200 (cursor-paginated envelope)
    const adminRes = await request(app.getHttpServer())
      .get('/api/v1/admin/auth-audit')
      .set('Authorization', `Bearer ${adminUser.accessToken}`)
      .expect(200);
    expect(adminRes.headers['cache-control']).toBe('no-store');
    expect(adminRes.body.success).toBe(true);
    expect(Array.isArray(adminRes.body.data)).toBe(true);
    expect(adminRes.body.meta).toEqual({
      paginationType: 'cursor',
      limit: 20,
      nextCursor: null,
      previousCursor: null,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    const record = (adminRes.body.data as Array<Record<string, unknown>>).find(
      (item) => item.id === seededLog.id,
    );
    expect(record).toBeDefined();
    expect(record).toMatchObject({
      id: seededLog.id,
      eventType: AuthAuditEventType.LOGIN_FAILED,
      outcome: AuthAuditOutcome.FAILURE,
      severity: AuthAuditSeverity.WARN,
      userId: regularUser.user.id,
      ipAddress: '203.0.113.25',
      userAgent: 'AdminAuditTest/1.0',
      deviceId: 'dev-1',
      failureReason: 'invalid_credentials',
      metadata: { attempt: 1 },
    });
    expect(record).not.toHaveProperty('identifierHash');
    expect(record).not.toHaveProperty('pepperVersion');

    // SUPER_ADMIN -> 200
    const superAdminRes = await request(app.getHttpServer())
      .get('/api/v1/admin/auth-audit')
      .set('Authorization', `Bearer ${superAdminUser.accessToken}`)
      .expect(200);
    expect(superAdminRes.headers['cache-control']).toBe('no-store');
    expect(superAdminRes.body.data).toHaveLength(1);
  });

  it('enforces 400/401/403/404/200 on GET /api/v1/admin/auth-audit/:id', async () => {
    const regularUser = await seedUserWithToken(SystemRoleEnum.USER);
    const adminUser = await seedUserWithToken(SystemRoleEnum.ADMIN);
    const superAdminUser = await seedUserWithToken(SystemRoleEnum.SUPER_ADMIN);

    const seededLog = await auditRepo.append({
      eventType: AuthAuditEventType.LOGOUT,
      outcome: AuthAuditOutcome.SUCCESS,
      severity: AuthAuditSeverity.INFO,
      userId: regularUser.user.id,
      actorId: null,
      sessionId: randomUUID(),
      requestId: randomUUID(),
      ipAddress: '198.51.100.7',
      userAgent: 'AdminAuditTest/1.0',
      deviceId: null,
      identifierHash: Buffer.alloc(32, 0xbb),
      pepperVersion: 1,
      failureReason: null,
      metadata: {},
    });

    // Anonymous -> 401
    await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit/${seededLog.id}`)
      .expect(401);

    // USER -> 403
    await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit/${seededLog.id}`)
      .set('Authorization', `Bearer ${regularUser.accessToken}`)
      .expect(403);

    // Invalid UUID -> 400
    await request(app.getHttpServer())
      .get('/api/v1/admin/auth-audit/not-a-valid-uuid')
      .set('Authorization', `Bearer ${adminUser.accessToken}`)
      .expect(400);

    // Missing UUID -> 404
    const notFoundRes = await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit/${randomUUID()}`)
      .set('Authorization', `Bearer ${adminUser.accessToken}`)
      .expect(404);
    expect(notFoundRes.body.errorCode).toBe(ErrorCode.RESOURCE_NOT_FOUND);

    // Existing UUID as ADMIN -> 200
    const foundRes = await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit/${seededLog.id}`)
      .set('Authorization', `Bearer ${adminUser.accessToken}`)
      .expect(200);
    expect(foundRes.headers['cache-control']).toBe('no-store');
    expect(foundRes.body.data).toMatchObject({
      id: seededLog.id,
      eventType: AuthAuditEventType.LOGOUT,
      userId: regularUser.user.id,
      ipAddress: '198.51.100.7',
    });
    expect(foundRes.body.data).not.toHaveProperty('identifierHash');
    expect(foundRes.body.data).not.toHaveProperty('pepperVersion');

    // Existing UUID as SUPER_ADMIN -> 200
    await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit/${seededLog.id}`)
      .set('Authorization', `Bearer ${superAdminUser.accessToken}`)
      .expect(200);
  });

  it('restricts DELETE /api/v1/admin/auth-audit/:id to SUPER_ADMIN, enforces 400/401/403/404/204, logs security event, and removes row under immutability triggers', async () => {
    const regularUser = await seedUserWithToken(SystemRoleEnum.USER);
    const adminUser = await seedUserWithToken(SystemRoleEnum.ADMIN);
    const superAdminUser = await seedUserWithToken(SystemRoleEnum.SUPER_ADMIN);

    const seededLog = await auditRepo.append({
      eventType: AuthAuditEventType.PASSWORD_CHANGED,
      outcome: AuthAuditOutcome.SUCCESS,
      severity: AuthAuditSeverity.WARN,
      userId: regularUser.user.id,
      actorId: regularUser.user.id,
      sessionId: null,
      requestId: randomUUID(),
      ipAddress: '198.51.100.8',
      userAgent: 'AdminAuditTest/1.0',
      deviceId: null,
      identifierHash: null,
      pepperVersion: null,
      failureReason: null,
      metadata: { revokedSessionCount: 2 },
    });

    // Anonymous -> 401
    await request(app.getHttpServer())
      .delete(`/api/v1/admin/auth-audit/${seededLog.id}`)
      .expect(401);

    // USER -> 403
    await request(app.getHttpServer())
      .delete(`/api/v1/admin/auth-audit/${seededLog.id}`)
      .set('Authorization', `Bearer ${regularUser.accessToken}`)
      .expect(403);

    // ADMIN -> 403 (method-level SUPER_ADMIN override)
    const adminForbidden = await request(app.getHttpServer())
      .delete(`/api/v1/admin/auth-audit/${seededLog.id}`)
      .set('Authorization', `Bearer ${adminUser.accessToken}`)
      .expect(403);
    expect(adminForbidden.body.errorCode).toBe(ErrorCode.AUTHZ_FORBIDDEN);

    // Invalid UUID -> 400
    await request(app.getHttpServer())
      .delete('/api/v1/admin/auth-audit/not-a-uuid')
      .set('Authorization', `Bearer ${superAdminUser.accessToken}`)
      .expect(400);

    // Missing UUID -> 404
    const notFoundRes = await request(app.getHttpServer())
      .delete(`/api/v1/admin/auth-audit/${randomUUID()}`)
      .set('Authorization', `Bearer ${superAdminUser.accessToken}`)
      .expect(404);
    expect(notFoundRes.body.errorCode).toBe(ErrorCode.RESOURCE_NOT_FOUND);

    // SUPER_ADMIN deletes existing record -> 204 No Content + securityEvent log
    const securitySpy = vi.spyOn(AppLogger.prototype, 'securityEvent');
    try {
      const deleteRes = await request(app.getHttpServer())
        .delete(`/api/v1/admin/auth-audit/${seededLog.id}`)
        .set('Authorization', `Bearer ${superAdminUser.accessToken}`)
        .expect(204);
      expect(deleteRes.headers['cache-control']).toBe('no-store');
      expect(deleteRes.text).toBe('');
      expect(securitySpy).toHaveBeenCalledWith('admin.auth_audit_deleted', {
        actorId: superAdminUser.user.id,
        targetAuditId: seededLog.id,
      });
    } finally {
      securitySpy.mockRestore();
    }

    // Subsequent GET /:id -> 404
    await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit/${seededLog.id}`)
      .set('Authorization', `Bearer ${superAdminUser.accessToken}`)
      .expect(404);
  });

  it('persists real login and logout audit events via AuditModule and exposes them through /api/v1/admin/auth-audit', async () => {
    const member = await seedUserWithToken(SystemRoleEnum.USER);
    const admin = await seedUserWithToken(SystemRoleEnum.ADMIN);

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', appUrl)
      .set('User-Agent', 'AuditE2EClient/1.0')
      .send({ email: member.user.email, password: member.password })
      .expect(200);

    const loginAccessToken = loginRes.body.data.accessToken as string;
    expect(loginAccessToken).toBeTypeOf('string');

    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${loginAccessToken}`)
      .set('User-Agent', 'AuditE2EClient/1.0')
      .expect(204);

    await flushAuditEvents(app);

    const listRes = await request(app.getHttpServer())
      .get('/api/v1/admin/auth-audit')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);

    const records = listRes.body.data as Array<Record<string, unknown>>;
    const loginEvent = records.find(
      (r) =>
        r.eventType === AuthAuditEventType.LOGIN_SUCCESS &&
        r.userId === member.user.id,
    );
    const logoutEvent = records.find(
      (r) =>
        r.eventType === AuthAuditEventType.LOGOUT &&
        r.userId === member.user.id,
    );

    expect(loginEvent).toBeDefined();
    expect(logoutEvent).toBeDefined();
    expect(loginEvent?.sessionId).toBeTruthy();
    expect(logoutEvent?.sessionId).toBe(loginEvent?.sessionId);
    expect(loginEvent?.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(loginEvent?.userAgent).toBe('AuditE2EClient/1.0');
    expect(loginEvent).not.toHaveProperty('identifierHash');
    expect(loginEvent).not.toHaveProperty('pepperVersion');

    // Confirm single-record GET returns the exact same login event
    const detailRes = await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit/${String(loginEvent?.id)}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(detailRes.body.data).toMatchObject({
      id: loginEvent?.id,
      eventType: AuthAuditEventType.LOGIN_SUCCESS,
      userId: member.user.id,
      sessionId: loginEvent?.sessionId,
    });
  });

  it('supports forward/backward cursor pagination, microsecond tie-breaking, filters, bilingual validation.cursor.exclusive, and index-backed EXPLAIN', async () => {
    const admin = await seedUserWithToken(SystemRoleEnum.ADMIN);
    const baseTs = '2026-11-27T01:00:00.123456Z';

    // Seed 5 rows sharing the EXACT same microsecond timestamp to verify deterministic UUID tie-breaking
    for (let i = 0; i < 5; i += 1) {
      await dataSource.query(
        `INSERT INTO "auth_audit_logs" ("created_at", "event_type", "outcome", "severity", "metadata")
         VALUES ($1::timestamptz, $2, $3, $4, '{}'::jsonb)`,
        [
          baseTs,
          i % 2 === 0 ? AuthAuditEventType.LOGIN_SUCCESS : AuthAuditEventType.LOGOUT,
          AuthAuditOutcome.SUCCESS,
          AuthAuditSeverity.INFO,
        ],
      );
    }

    // Page 1 (limit=2)
    const p1 = await request(app.getHttpServer())
      .get('/api/v1/admin/auth-audit?limit=2')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(p1.body.data).toHaveLength(2);
    expect(p1.body.meta.paginationType).toBe('cursor');
    expect(p1.body.meta.hasNextPage).toBe(true);
    expect(p1.body.meta.hasPreviousPage).toBe(false);
    expect(p1.body.meta.nextCursor).toBeTypeOf('string');

    // Page 2 via `after`
    const p2 = await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit?limit=2&after=${encodeURIComponent(p1.body.meta.nextCursor as string)}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(p2.body.data).toHaveLength(2);
    expect(p2.body.meta.hasNextPage).toBe(true);
    expect(p2.body.meta.hasPreviousPage).toBe(true);

    const p1Ids = (p1.body.data as Array<{ id: string }>).map((r) => r.id);
    const p2Ids = (p2.body.data as Array<{ id: string }>).map((r) => r.id);
    expect(p1Ids.some((id) => p2Ids.includes(id))).toBe(false);

    // Concurrent insert while paging: must NOT shift or duplicate pages
    await dataSource.query(
      `INSERT INTO "auth_audit_logs" ("created_at", "event_type", "outcome", "severity", "metadata")
       VALUES ('2026-11-27T02:00:00.000000Z', $1, $2, $3, '{}'::jsonb)`,
      [AuthAuditEventType.LOGIN_SUCCESS, AuthAuditOutcome.SUCCESS, AuthAuditSeverity.INFO],
    );

    // Backward via `before` from Page 2 returns exact Page 1 items in DESC order
    const backToP1 = await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit?limit=2&before=${encodeURIComponent(p2.body.meta.previousCursor as string)}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect((backToP1.body.data as Array<{ id: string }>).map((r) => r.id)).toEqual(p1Ids);
    expect(backToP1.body.meta.hasNextPage).toBe(true);

    // Dual cursor `after` + `before` -> 400 localized in en and ar
    const exclusiveEn = await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit?after=${encodeURIComponent(p1.body.meta.nextCursor as string)}&before=${encodeURIComponent(p2.body.meta.previousCursor as string)}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Accept-Language', 'en')
      .expect(400);
    expect(exclusiveEn.body.issues).toEqual([
      { field: 'before', message: 'Provide either after or before cursor, not both.' },
    ]);

    const exclusiveAr = await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit?after=${encodeURIComponent(p1.body.meta.nextCursor as string)}&before=${encodeURIComponent(p2.body.meta.previousCursor as string)}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Accept-Language', 'ar')
      .expect(400);
    expect(exclusiveAr.body.issues).toEqual([
      { field: 'before', message: 'يرجى تحديد مؤشر after أو before وليس كليهما.' },
    ]);

    // Filter by eventType
    const filtered = await request(app.getHttpServer())
      .get(`/api/v1/admin/auth-audit?eventType=${AuthAuditEventType.LOGOUT}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(
      (filtered.body.data as Array<{ eventType: string }>).every(
        (r) => r.eventType === AuthAuditEventType.LOGOUT,
      ),
    ).toBe(true);

    // EXPLAIN (FORMAT JSON) check: ensure composite index scan without top-level Sort node
    const explainRows = await dataSource.transaction(async (em) => {
      await em.query(`SET LOCAL enable_seqscan = off`);
      return (await em.query(
        `EXPLAIN (FORMAT JSON)
         SELECT "id", "created_at"
         FROM "auth_audit_logs"
         WHERE ("created_at", "id") < ($1::timestamptz, $2::uuid)
         ORDER BY "created_at" DESC, "id" DESC
         LIMIT 21`,
        [baseTs, p1Ids[1]],
      )) as Array<{ 'QUERY PLAN': Array<{ Plan: { 'Node Type': string } }> }>;
    });
    const rootPlanNode = explainRows[0]?.['QUERY PLAN']?.[0]?.Plan?.['Node Type'];
    expect(rootPlanNode).not.toBe('Sort');
  });

  it('does not leak statement_timeout into caller transaction and surfaces 57014 as 503 + Retry-After', async () => {
    const { paginateCursor } = await import(
      '../src/infrastructure/database/pagination/cursor-paginator.js'
    );
    const { AUTH_AUDIT_SORT_COLUMNS } = await import(
      '../src/modules/iam/auth-audit/repositories/auth-audit-log.repository.js'
    );

    // 1. Non-leakage inside a caller transaction
    await dataSource.transaction(async (em) => {
      const [{ before }] = (await em.query(
        `SELECT current_setting('statement_timeout') AS "before"`,
      )) as Array<{ before: string }>;

      const qb = em.getRepository(AuthAuditLogEntity).createQueryBuilder('audit');
      await paginateCursor(qb, {
        limit: 5,
        hasToManyJoin: false,
        allowlist: AUTH_AUDIT_SORT_COLUMNS,
        defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
        timeoutMs: 250,
        entityManager: em,
      });

      const [{ after }] = (await em.query(
        `SELECT current_setting('statement_timeout') AS "after"`,
      )) as Array<{ after: string }>;
      expect(after).toBe(before);
    });

    // 2. End-to-end 57014 -> 503 + Retry-After
    const admin = await seedUserWithToken(SystemRoleEnum.ADMIN);
    const auditRepoInstance = app.get(AuthAuditLogRepository);
    const spy = vi
      .spyOn(auditRepoInstance, 'findPaginated')
      .mockRejectedValueOnce(AppException.databaseTimeout(5000));

    try {
      const res = await request(app.getHttpServer())
        .get('/api/v1/admin/auth-audit')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .expect(503);
      expect(res.headers['retry-after']).toBe('5');
      expect(res.body.errorCode).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    } finally {
      spy.mockRestore();
    }
  });
});
