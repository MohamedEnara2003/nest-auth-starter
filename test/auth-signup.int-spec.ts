import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import type { FastifyReply } from 'fastify';
import { DataSource } from 'typeorm';
import type { Redis } from 'ioredis';
import { AppLogger } from '@common/logger/logger.service.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { DeviceTypeEnum } from '@common/enums/device.enum.js';
import { CommonModule } from '@common/common.module.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { CookieModule } from '@infrastructure/cookies/cookie.module.js';
import { SIGNUP_TOKEN_COOKIE_NAME } from '@infrastructure/cookies/cookie.constants.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { CustomJwtModule } from '@infrastructure/jwt/custom-jwt.module.js';
import { QUEUE_NAMES } from '@infrastructure/queue/queue.constants.js';
import {
  REDIS_CLIENT,
  REDIS_PREFIXES,
} from '@infrastructure/redis/constants/redis.constants.js';
import { AuthModule } from '@modules/iam/auth/auth.module.js';
import { AuthService } from '@modules/iam/auth/auth.service.js';
import { RedisUnavailableError } from '@infrastructure/redis/redis.errors.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { UserCredentialEntity } from '@modules/iam/credentials/entities/user-credential.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { UsersService } from '@modules/iam/users/users.service.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { ConfigModule } from '@config/config.module.js';
import type { IDeviceInfo } from '@common/types/device.model.js';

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

interface SignupFixture {
  email: string;
  tokenHash: string;
  reply: FastifyReply;
  setCookie: ReturnType<typeof vi.fn>;
}

interface SeededSession {
  fixture: SignupFixture;
  user: UserEntity;
  session: UserSessionEntity;
  locator: string;
  secret: string;
  rawRefreshToken: string;
  refreshTokenHash: Buffer;
}

describe('Signup saga integration', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let redis: Redis;
  let authService: AuthService;
  let cache: CacheService;
  let pepper: PepperService;
  let redisKeyHasher: RedisKeyHasherService;
  let authState: AuthStateService;
  let credentialRepository: UserCredentialRepository;
  let sessionsService: SessionsService;
  let config: ConfigService;
  const fixtures: SignupFixture[] = [];
  const capturedLogs: string[] = [];

  const deviceInfo: IDeviceInfo = {
    userAgent: 'integration-browser/1.0',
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
    authService = moduleRef.get(AuthService);
    cache = moduleRef.get(CacheService);
    pepper = moduleRef.get(PepperService);
    redisKeyHasher = moduleRef.get(RedisKeyHasherService);
    authState = moduleRef.get(AuthStateService);
    credentialRepository = moduleRef.get(UserCredentialRepository);
    sessionsService = moduleRef.get(SessionsService);
    config = moduleRef.get(ConfigService);

    vi.spyOn(AppLogger.prototype, 'log').mockImplementation(
      (message, context) => {
        capturedLogs.push(JSON.stringify([message, context]));
      },
    );
    vi.spyOn(AppLogger.prototype, 'error').mockImplementation(
      (message, trace, context) => {
        capturedLogs.push(JSON.stringify([message, trace, context]));
      },
    );
    vi.spyOn(AppLogger.prototype, 'warn').mockImplementation(
      (message, context) => {
        capturedLogs.push(JSON.stringify([message, context]));
      },
    );
    vi.spyOn(AppLogger.prototype, 'securityEvent').mockImplementation(
      (event, context) => {
        capturedLogs.push(JSON.stringify([event, context]));
      },
    );
  }, 30_000);

  beforeEach(() => {
    capturedLogs.length = 0;
  });

  afterEach(async () => {
    const userRepository = dataSource.getRepository(UserEntity);
    const sessionRepository = dataSource.getRepository(UserSessionEntity);
    for (const fixture of fixtures.splice(0)) {
      const users = await userRepository.find({
        where: { email: fixture.email },
      });
      for (const user of users) {
        const sessions = await sessionRepository.find({
          where: { userId: user.id },
        });
        for (const session of sessions) {
          await authState.deleteActive(session.id);
          await redis.del(`auth:revoked:{${session.id}}`);
        }
        await userRepository.delete({ id: user.id });
      }
      await cache.del(fixture.tokenHash, REDIS_PREFIXES.SIGNUP_TOKEN);
      await cache.del(fixture.tokenHash, REDIS_PREFIXES.SIGNUP_CLAIM);
    }
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await moduleRef?.close();
  });

  async function createFixture(email = `signup-${randomUUID()}@example.test`) {
    const rawSignupToken = randomBytes(32).toString('base64url');
    const tokenHash = redisKeyHasher.digest(
      HashPurpose.SIGNUP_TOKEN,
      rawSignupToken,
    );
    await cache.set(
      tokenHash,
      {
        email,
        uaHash: createHash('sha256').update(deviceInfo.userAgent).digest('hex'),
      },
      {
        ttlSeconds: 900,
        namespace: REDIS_PREFIXES.SIGNUP_TOKEN,
        jitterSeconds: 0,
      },
    );
    const { reply, setCookie } = makeReply(
      SIGNUP_TOKEN_COOKIE_NAME,
      rawSignupToken,
    );
    const fixture = { email, tokenHash, reply, setCookie };
    fixtures.push(fixture);
    return fixture;
  }

  function makeReply(cookieName: string, value: string) {
    const setCookie = vi.fn().mockReturnThis();
    const clearCookie = vi.fn().mockReturnThis();
    const reply = {
      request: { cookies: { [cookieName]: value } },
      setCookie,
      clearCookie,
    } as unknown as FastifyReply;
    return { reply, setCookie, clearCookie };
  }

  async function createSessionFixture(
    pepperVersion = pepper.currentVersion,
  ): Promise<SeededSession> {
    const fixture = await createFixture();
    const user = await moduleRef.get(UsersService).createUser(
      {
        email: fixture.email,
        displayName: 'Refresh integration user',
        locale: SupportedLanguage.EN,
      },
      dataSource.manager,
    );
    const locator = randomBytes(16).toString('base64url');
    const secret = randomBytes(32).toString('base64url');
    const refreshTokenHash = pepper.hashWithVersion(
      HashPurpose.REFRESH_TOKEN,
      secret,
      pepperVersion,
    );
    if (!refreshTokenHash) {
      throw new Error(`Pepper version ${pepperVersion} is unavailable`);
    }
    const now = Date.now();
    const session = await sessionsService.createSession(
      {
        userId: user.id,
        refreshTokenHash,
        refreshTokenLocator: locator,
        pepperVersion,
        expiresAt: new Date(now + 7 * 86400_000),
        absoluteExpiresAt: new Date(now + 30 * 86400_000),
        deviceInfo,
      },
      dataSource.manager,
    );
    return {
      fixture,
      user,
      session,
      locator,
      secret,
      rawRefreshToken: `${locator}.${secret}`,
      refreshTokenHash,
    };
  }

  async function expectStatus(
    action: Promise<unknown>,
    expectedStatus: number,
  ): Promise<AppException> {
    let caught: unknown;
    try {
      await action;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppException);
    const exception = caught as AppException;
    expect(exception.getStatus()).toBe(expectedStatus);
    return exception;
  }

  async function expectNoRows(email: string): Promise<void> {
    const [counts] = await dataSource.query(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE email = $1) AS users,
         (SELECT COUNT(*) FROM user_credentials credential
           JOIN users user_row ON user_row.id = credential.user_id
           WHERE user_row.email = $1) AS credentials,
         (SELECT COUNT(*) FROM user_sessions session
           JOIN users user_row ON user_row.id = session.user_id
           WHERE user_row.email = $1) AS sessions`,
      [email],
    );
    expect(Number(counts.users)).toBe(0);
    expect(Number(counts.credentials)).toBe(0);
    expect(Number(counts.sessions)).toBe(0);
  }

  it('creates user, credential and session without persisting or logging the raw refresh token', async () => {
    const fixture = await createFixture();

    const response = await authService.signupComplete(
      { password: 'a-strong-integration-password' },
      deviceInfo,
      fixture.reply,
    );

    const cookieName = config.getOrThrow<string>('COOKIE_NAME');
    const refreshCookieCall = fixture.setCookie.mock.calls.find(
      ([name]) => name === cookieName,
    );
    expect(refreshCookieCall).toBeDefined();
    const rawRefreshToken = refreshCookieCall?.[1];
    expect(typeof rawRefreshToken).toBe('string');
    if (typeof rawRefreshToken !== 'string') {
      throw new Error('Refresh cookie was not set');
    }

    const [locator, secret] = rawRefreshToken.split('.');
    const user = await dataSource
      .getRepository(UserEntity)
      .findOneByOrFail({ email: fixture.email });
    const credential = await dataSource
      .getRepository(UserCredentialEntity)
      .findOneByOrFail({ userId: user.id });
    const session = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ userId: user.id });
    const expectedHash = pepper.hash(HashPurpose.REFRESH_TOKEN, secret).hash;
    const databaseRows = JSON.stringify([user, credential, session]);

    expect(response.accessToken).toBeTypeOf('string');
    expect(session.refreshTokenLocator).toBe(locator);
    expect(session.refreshTokenHash).toEqual(expectedHash);
    expect(session.refreshTokenHash).not.toEqual(Buffer.from(rawRefreshToken));
    expect(session.refreshTokenHash.toString('base64')).not.toBe(
      rawRefreshToken,
    );
    expect(databaseRows).not.toContain(rawRefreshToken);
    expect(capturedLogs.join('\n')).not.toContain(rawRefreshToken);
  });

  it('maps duplicate email to 409, leaves no partial rows, and finalizes the signup claim', async () => {
    const fixture = await createFixture();
    const seededUser = await moduleRef.get(UsersService).createUser(
      {
        email: fixture.email,
        displayName: 'Existing user',
        locale: SupportedLanguage.EN,
      },
      dataSource.manager,
    );

    const exception = await expectStatus(
      authService.signupComplete(
        { password: 'a-strong-integration-password' },
        deviceInfo,
        fixture.reply,
      ),
      409,
    );

    expect(exception.code).toBe(ErrorCode.AUTH_EMAIL_ALREADY_EXISTS);
    expect(
      await dataSource
        .getRepository(UserEntity)
        .countBy({ email: fixture.email }),
    ).toBe(1);
    expect(
      await dataSource
        .getRepository(UserCredentialEntity)
        .countBy({ userId: seededUser.id }),
    ).toBe(0);
    expect(
      await dataSource
        .getRepository(UserSessionEntity)
        .countBy({ userId: seededUser.id }),
    ).toBe(0);
    expect(
      await cache.exists(fixture.tokenHash, REDIS_PREFIXES.SIGNUP_TOKEN),
    ).toBe(false);
    expect(
      await cache.exists(fixture.tokenHash, REDIS_PREFIXES.SIGNUP_CLAIM),
    ).toBe(false);
  });

  it('rolls back the user when credential creation fails and releases the claim', async () => {
    const fixture = await createFixture();
    const failure = vi
      .spyOn(credentialRepository, 'createCredential')
      .mockRejectedValue(new Error('forced credential insert failure'));

    try {
      await expect(
        authService.signupComplete(
          { password: 'a-strong-integration-password' },
          deviceInfo,
          fixture.reply,
        ),
      ).rejects.toThrow('forced credential insert failure');
    } finally {
      failure.mockRestore();
    }

    await expectNoRows(fixture.email);
    expect(
      await cache.exists(fixture.tokenHash, REDIS_PREFIXES.SIGNUP_CLAIM),
    ).toBe(false);
    expect(
      await cache.exists(fixture.tokenHash, REDIS_PREFIXES.SIGNUP_TOKEN),
    ).toBe(true);
  });

  it('rolls back user and credential when session creation fails and releases the claim', async () => {
    const fixture = await createFixture();
    const failure = vi
      .spyOn(sessionsService, 'createSession')
      .mockRejectedValue(new Error('forced session insert failure'));

    try {
      await expect(
        authService.signupComplete(
          { password: 'a-strong-integration-password' },
          deviceInfo,
          fixture.reply,
        ),
      ).rejects.toThrow('forced session insert failure');
    } finally {
      failure.mockRestore();
    }

    await expectNoRows(fixture.email);
    expect(
      await cache.exists(fixture.tokenHash, REDIS_PREFIXES.SIGNUP_CLAIM),
    ).toBe(false);
    expect(
      await cache.exists(fixture.tokenHash, REDIS_PREFIXES.SIGNUP_TOKEN),
    ).toBe(true);
  });

  it('allows exactly one concurrent completion for a signup token', async () => {
    const fixture = await createFixture();

    const results = await Promise.allSettled([
      authService.signupComplete(
        { password: 'a-strong-integration-password' },
        deviceInfo,
        fixture.reply,
      ),
      authService.signupComplete(
        { password: 'a-strong-integration-password' },
        deviceInfo,
        fixture.reply,
      ),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(
      1,
    );
    expect(
      await dataSource
        .getRepository(UserEntity)
        .countBy({ email: fixture.email }),
    ).toBe(1);
    const user = await dataSource
      .getRepository(UserEntity)
      .findOneByOrFail({ email: fixture.email });
    expect(
      await dataSource
        .getRepository(UserCredentialEntity)
        .countBy({ userId: user.id }),
    ).toBe(1);
    expect(
      await dataSource
        .getRepository(UserSessionEntity)
        .countBy({ userId: user.id }),
    ).toBe(1);
  });

  it('revokes the committed session and returns 503 when auth-state Redis write fails', async () => {
    const fixture = await createFixture();
    const failure = vi
      .spyOn(authState, 'setActiveJtiUnlessRevoked')
      .mockRejectedValue(
        new RedisUnavailableError(
          'write',
          new Error('forced Redis auth-state failure'),
        ),
      );

    try {
      const exception = await expectStatus(
        authService.signupComplete(
          { password: 'a-strong-integration-password' },
          deviceInfo,
          fixture.reply,
        ),
        503,
      );
      expect(exception.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    } finally {
      failure.mockRestore();
    }

    const user = await dataSource
      .getRepository(UserEntity)
      .findOneByOrFail({ email: fixture.email });
    const session = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ userId: user.id });
    expect(session.revokedAt).toBeInstanceOf(Date);
    expect(fixture.setCookie).not.toHaveBeenCalled();
    expect(
      await cache.exists(fixture.tokenHash, REDIS_PREFIXES.SIGNUP_CLAIM),
    ).toBe(false);
  });

  it('allows exactly one of six parallel refreshes to rotate the current token', async () => {
    const seeded = await createSessionFixture();
    const cookieName = config.getOrThrow<string>('COOKIE_NAME');
    const replies = Array.from({ length: 6 }, () =>
      makeReply(cookieName, seeded.rawRefreshToken),
    );

    const results = await Promise.allSettled(
      replies.map(({ reply }) => authService.refresh(reply)),
    );

    const fulfilled = results.filter(
      (
        result,
      ): result is PromiseFulfilledResult<
        Awaited<ReturnType<AuthService['refresh']>>
      > => result.status === 'fulfilled',
    );
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(5);
    for (const result of rejected) {
      expect(result.reason).toBeInstanceOf(AppException);
      expect((result.reason as AppException).getStatus()).toBe(409);
      expect((result.reason as AppException).code).toBe(
        ErrorCode.AUTH_REFRESH_RACE,
      );
    }

    const rotated = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: seeded.session.id });
    expect(rotated.refreshTokenHash).not.toEqual(seeded.refreshTokenHash);
    expect(rotated.previousRefreshTokenHash).toEqual(seeded.refreshTokenHash);
    expect(rotated.rotatedAt).toBeInstanceOf(Date);
    expect(
      replies.filter(({ setCookie }) => setCookie.mock.calls.length > 0),
    ).toHaveLength(1);
  });

  it('rejects refresh when revocation wins between the DB commit and Redis activation', async () => {
    const seeded = await createSessionFixture();
    await authState.setActiveJtiUnlessRevoked(
      seeded.session.id,
      'previous-active-jti',
      300,
    );
    const activate = authState.setActiveJtiUnlessRevoked.bind(authState);
    const interleaving = vi
      .spyOn(authState, 'setActiveJtiUnlessRevoked')
      .mockImplementation(async (sessionId, jti, ttlSeconds) => {
        await sessionsService.revokeSession(
          sessionId,
          SessionRevokeReason.LOGOUT,
        );
        return activate(sessionId, jti, ttlSeconds);
      });

    try {
      const exception = await expectStatus(
        authService.refresh(
          makeReply(
            config.getOrThrow<string>('COOKIE_NAME'),
            seeded.rawRefreshToken,
          ).reply,
        ),
        401,
      );
      expect(exception.code).toBe(ErrorCode.AUTH_REFRESH_INVALID);
    } finally {
      interleaving.mockRestore();
    }

    expect(await authState.getActiveJti(seeded.session.id)).toBeNull();
    expect((await authState.getSnapshot(seeded.session.id)).revoked).toBe(true);
    const session = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: seeded.session.id });
    expect(session.revokedAt).toBeInstanceOf(Date);
  });

  it('keeps revocation authoritative when refresh activation happens first', async () => {
    const seeded = await createSessionFixture();
    const activate = authState.setActiveJtiUnlessRevoked.bind(authState);
    const interleaving = vi
      .spyOn(authState, 'setActiveJtiUnlessRevoked')
      .mockImplementation(async (sessionId, jti, ttlSeconds) => {
        const activated = await activate(sessionId, jti, ttlSeconds);
        await sessionsService.revokeSession(
          sessionId,
          SessionRevokeReason.LOGOUT,
        );
        return activated;
      });

    try {
      const reply = makeReply(
        config.getOrThrow<string>('COOKIE_NAME'),
        seeded.rawRefreshToken,
      );
      const result = await authService.refresh(reply.reply);
      expect(result.accessToken).toBeTypeOf('string');
      expect(reply.setCookie).toHaveBeenCalled();
    } finally {
      interleaving.mockRestore();
    }

    expect(await authState.getActiveJti(seeded.session.id)).toBeNull();
    expect((await authState.getSnapshot(seeded.session.id)).revoked).toBe(true);
  });

  it('allows activation after the finite revocation fence expires', async () => {
    const sid = `fence-${randomUUID()}`;
    await authState.markRevoked(sid, 1);
    expect((await authState.getSnapshot(sid)).revoked).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 1100));

    expect((await authState.getSnapshot(sid)).revoked).toBe(false);
    await expect(
      authState.setActiveJtiUnlessRevoked(sid, 'after-fence-jti', 30),
    ).resolves.toBe(true);
    await authState.deleteActive(sid);
  });

  it.each([
    'idle expiry',
    'absolute expiry',
    'revoked session',
    'suspended user',
  ])('rejects refresh for an %s without rotating', async (condition) => {
    const seeded = await createSessionFixture();
    const now = Date.now();

    if (condition === 'idle expiry') {
      await dataSource.query(
        'UPDATE user_sessions SET created_at = $1, expires_at = $2 WHERE id = $3',
        [
          new Date(now - 2 * 86400_000),
          new Date(now - 86400_000),
          seeded.session.id,
        ],
      );
    } else if (condition === 'absolute expiry') {
      await dataSource.query(
        'UPDATE user_sessions SET created_at = $1, expires_at = $2, absolute_expires_at = $3 WHERE id = $4',
        [
          new Date(now - 3 * 86400_000),
          new Date(now - 2 * 86400_000),
          new Date(now - 86400_000),
          seeded.session.id,
        ],
      );
    } else if (condition === 'revoked session') {
      await sessionsService.revokeSession(
        seeded.session.id,
        SessionRevokeReason.LOGOUT,
      );
    } else {
      await moduleRef
        .get(UsersService)
        .setStatus(seeded.user.id, UserStatus.SUSPENDED);
    }

    await expectStatus(
      authService.refresh(
        makeReply(
          config.getOrThrow<string>('COOKIE_NAME'),
          seeded.rawRefreshToken,
        ).reply,
      ),
      401,
    );

    const session = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: seeded.session.id });
    expect(session.refreshTokenHash).toEqual(seeded.refreshTokenHash);
    expect(session.previousRefreshTokenHash).toBeNull();
    expect(session.rotatedAt).toBeNull();
  });

  it('rejects a previous token inside the grace window without revocation', async () => {
    const seeded = await createSessionFixture();
    const previousSecret = randomBytes(32).toString('base64url');
    const previousHash = pepper.hashWithVersion(
      HashPurpose.REFRESH_TOKEN,
      previousSecret,
      1,
    );
    if (!previousHash) throw new Error('Previous test pepper is unavailable');
    await dataSource.getRepository(UserSessionEntity).update(
      { id: seeded.session.id },
      {
        previousRefreshTokenHash: previousHash,
        previousPepperVersion: 1,
        rotatedAt: new Date(),
      },
    );

    const exception = await expectStatus(
      authService.refresh(
        makeReply(
          config.getOrThrow<string>('COOKIE_NAME'),
          `${seeded.locator}.${previousSecret}`,
        ).reply,
      ),
      409,
    );

    expect(exception.code).toBe(ErrorCode.AUTH_REFRESH_RACE);
    const session = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: seeded.session.id });
    expect(session.revokedAt).toBeNull();
    expect(session.refreshTokenHash).toEqual(seeded.refreshTokenHash);
  });

  it('allows only one concurrent refresh rotation for the same token', async () => {
    const seeded = await createSessionFixture();
    const cookieName = config.getOrThrow<string>('COOKIE_NAME');
    const firstReply = makeReply(cookieName, seeded.rawRefreshToken);
    const secondReply = makeReply(cookieName, seeded.rawRefreshToken);

    const results = await Promise.allSettled([
      authService.refresh(firstReply.reply),
      authService.refresh(secondReply.reply),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (!rejected) throw new Error('Expected one refresh attempt to fail');
    expect(rejected.reason).toBeInstanceOf(AppException);
    if (!(rejected.reason instanceof AppException)) {
      throw new Error('Expected refresh race to return an application error');
    }
    expect(rejected.reason.getStatus()).toBe(409);
    expect(rejected.reason.code).toBe(ErrorCode.AUTH_REFRESH_RACE);
    expect([
      firstReply.setCookie.mock.calls.length,
      secondReply.setCookie.mock.calls.length,
    ].sort((left, right) => left - right)).toEqual([0, 1]);

    const rotatedSession = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: seeded.session.id });
    expect(rotatedSession.revokedAt).toBeNull();
    expect(rotatedSession.refreshTokenHash).not.toEqual(
      seeded.refreshTokenHash,
    );
    expect(rotatedSession.previousRefreshTokenHash).toEqual(
      seeded.refreshTokenHash,
    );
    expect(rotatedSession.rotatedAt).toBeInstanceOf(Date);
  });

  it('revokes and deletes Redis state when a previous token is reused outside grace', async () => {
    const seeded = await createSessionFixture();
    const previousSecret = randomBytes(32).toString('base64url');
    const previousHash = pepper.hashWithVersion(
      HashPurpose.REFRESH_TOKEN,
      previousSecret,
      1,
    );
    if (!previousHash) throw new Error('Previous test pepper is unavailable');
    await dataSource.getRepository(UserSessionEntity).update(
      { id: seeded.session.id },
      {
        previousRefreshTokenHash: previousHash,
        previousPepperVersion: 1,
        rotatedAt: new Date(Date.now() - 30_000),
      },
    );
    await authState.setActiveJtiUnlessRevoked(
      seeded.session.id,
      'active-jti',
      300,
    );

    const exception = await expectStatus(
      authService.refresh(
        makeReply(
          config.getOrThrow<string>('COOKIE_NAME'),
          `${seeded.locator}.${previousSecret}`,
        ).reply,
      ),
      401,
    );

    expect(exception.code).toBe(ErrorCode.AUTH_REFRESH_REUSED);
    const session = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: seeded.session.id });
    expect(session.revokedAt).toBeInstanceOf(Date);
    expect(await authState.getActiveJti(seeded.session.id)).toBeNull();
    expect(capturedLogs.join('\n')).toContain('refresh_token_reuse');
  });

  it('verifies an old pepper version and records both versions during refresh rotation', async () => {
    const seeded = await createSessionFixture(1);
    const cookieName = config.getOrThrow<string>('COOKIE_NAME');
    const reply = makeReply(cookieName, seeded.rawRefreshToken);

    await authService.refresh(reply.reply);

    const rotated = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: seeded.session.id });
    expect(rotated.pepperVersion).toBe(pepper.currentVersion);
    expect(rotated.previousPepperVersion).toBe(1);
    expect(rotated.previousRefreshTokenHash).toEqual(seeded.refreshTokenHash);

    const oldTokenRace = await expectStatus(
      authService.refresh(makeReply(cookieName, seeded.rawRefreshToken).reply),
      409,
    );
    expect(oldTokenRace.code).toBe(ErrorCode.AUTH_REFRESH_RACE);
  });

  it('restores the previous DB hash after Redis failure and returns no cookie', async () => {
    const seeded = await createSessionFixture();
    const reply = makeReply(
      config.getOrThrow<string>('COOKIE_NAME'),
      seeded.rawRefreshToken,
    );
    const failure = vi
      .spyOn(authState, 'setActiveJtiUnlessRevoked')
      .mockRejectedValue(new Error('forced Redis failure'));

    try {
      const exception = await expectStatus(
        authService.refresh(reply.reply),
        503,
      );
      expect(exception.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    } finally {
      failure.mockRestore();
    }

    const restored = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: seeded.session.id });
    expect(restored.refreshTokenHash).toEqual(seeded.refreshTokenHash);
    expect(restored.pepperVersion).toBe(seeded.session.pepperVersion);
    expect(restored.previousRefreshTokenHash).toBeNull();
    expect(restored.previousPepperVersion).toBeNull();
    expect(restored.rotatedAt).toBeNull();
    expect(restored.lastUsedAt).toBeNull();
    expect(reply.setCookie).not.toHaveBeenCalled();
  });

  it('logs failed refresh compensation and returns 503 without leaking a cookie', async () => {
    const seeded = await createSessionFixture();
    const reply = makeReply(
      config.getOrThrow<string>('COOKIE_NAME'),
      seeded.rawRefreshToken,
    );
    const redisFailure = vi
      .spyOn(authState, 'setActiveJtiUnlessRevoked')
      .mockRejectedValue(new Error('forced Redis failure'));
    const compensationFailure = vi
      .spyOn(sessionsService, 'restoreRefreshToken')
      .mockRejectedValue(new Error('forced DB restore failure'));

    try {
      const exception = await expectStatus(
        authService.refresh(reply.reply),
        503,
      );
      expect(exception.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    } finally {
      redisFailure.mockRestore();
      compensationFailure.mockRestore();
    }

    const stillRotated = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: seeded.session.id });
    expect(stillRotated.refreshTokenHash).not.toEqual(seeded.refreshTokenHash);
    expect(stillRotated.previousRefreshTokenHash).toEqual(
      seeded.refreshTokenHash,
    );
    expect(capturedLogs.join('\n')).toContain(
      'Refresh rotation recovery failed; reconciliation is required',
    );
    expect(reply.setCookie).not.toHaveBeenCalled();
  });
});
