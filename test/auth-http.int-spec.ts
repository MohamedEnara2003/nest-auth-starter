import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  Controller,
  Get,
  Injectable,
  Module,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import {
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { SkipThrottle } from '@nestjs/throttler';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import type { FastifyRequest } from 'fastify';
import request, { type Response } from 'supertest';
import { Redis } from 'ioredis';
import { DataSource, IsNull } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { AuthModule } from '../src/modules/iam/auth/auth.module.js';
import { CustomThrottlerModule } from '../src/infrastructure/throttler/custom-throttler.module.js';
import { CustomThrottlerGuard } from '@common/guards/custom-throttler.guard.js';
import { AccessTokenGuard } from '../src/modules/iam/auth/guards/access-token.guard.js';
import { CookieCsrfGuard } from '../src/modules/iam/auth/guards/cookie-csrf.guard.js';
import { Public } from '@common/decorators/public.decorator.js';
import { Roles } from '@common/decorators/roles.decorator.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { RolesGuard } from '@common/guards/roles.guard.js';
import { DatabaseModule } from '../src/infrastructure/database/database.module.js';
import { RedisModule } from '../src/infrastructure/redis/redis.module.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import { QUEUE_NAMES } from '@infrastructure/queue/queue.constants.js';
import { CustomJwtService } from '@infrastructure/jwt/custom-jwt.service.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { SIGNUP_TOKEN_COOKIE_NAME } from '@infrastructure/cookies/cookie.constants.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { UsersService } from '@modules/iam/users/users.service.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { SessionsService } from '@modules/iam/sessions/sessions.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { DeviceTypeEnum } from '@common/enums/device.enum.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { LoginAttemptService } from '@modules/iam/auth/services/login-attempt.service.js';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { AuthStateRedisError } from '@infrastructure/redis/services/auth-state.service.js';
import { RedisUnavailableError } from '@infrastructure/redis/redis.errors.js';
import type { LuaScript } from '@infrastructure/redis/lua/lua-script.js';
import { configureApp, createFastifyAdapter } from '../src/app.bootstrap.js';
import { validateEnv } from '../src/config/env.schema.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import { OTPTypeEnum } from '@common/enums/otp-type.enum.js';
import { OtpService } from '@modules/iam/otp/otp.service.js';
import { PasswordResetTokenEntity } from '@modules/iam/credentials/entities/password-reset-token.entity.js';
import { UserCredentialEntity } from '@modules/iam/credentials/entities/user-credential.entity.js';
import { TotpCryptoService } from '@modules/iam/totp/services/totp-crypto.service.js';
import { TotpService } from '@modules/iam/totp/services/totp.service.js';
import { EncryptionService } from '@infrastructure/crypto/services/encryption.service.js';
import { UserTotpCredentialEntity } from '@modules/iam/totp/entities/user-totp-credential.entity.js';
import { UserRecoveryCodeEntity } from '@modules/iam/totp/entities/user-recovery-code.entity.js';
import { AuthSessionIssuer } from '../src/modules/iam/auth/services/auth-session-issuer.service.js';
import {
  CAPTCHA_VERIFIER,
  type ICaptchaVerifier,
} from '@infrastructure/captcha/captcha-verifier.interface.js';
import { Secret, TOTP } from 'otpauth';

@Injectable()
class TestRoleUserGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (request.headers['x-test-user'] !== 'true') return true;

    const rawRole = request.headers['x-test-role'];
    const role = Object.values(SystemRoleEnum).find(
      (candidate) => candidate === rawRole,
    );
    request.user = {
      userId: 'role-guard-test-user',
      sessionId: 'role-guard-test-session',
      ...(role === undefined ? {} : { role }),
    };
    return true;
  }
}

@Controller('test/role-guard/no-metadata')
@Public()
@SkipThrottle()
@UseGuards(TestRoleUserGuard, RolesGuard)
class NoRoleTestController {
  @Get()
  noMetadata() {
    return { ok: true };
  }
}

@Controller('test/role-guard')
@Public()
@SkipThrottle()
@UseGuards(TestRoleUserGuard, RolesGuard)
@Roles(SystemRoleEnum.USER)
class RoleMetadataTestController {
  @Get('class')
  classRole() {
    return { ok: true };
  }

  @Get('handler-override')
  @Roles(SystemRoleEnum.ADMIN)
  handlerOverride() {
    return { ok: true };
  }

  @Get('missing-user')
  @Roles(SystemRoleEnum.ADMIN)
  missingUser() {
    return { ok: true };
  }

  @Get('wrong-role')
  @Roles(SystemRoleEnum.ADMIN)
  wrongRole() {
    return { ok: true };
  }

  @Get('missing-role')
  @Roles(SystemRoleEnum.ADMIN)
  missingRole() {
    return { ok: true };
  }
}

@Module({
  controllers: [NoRoleTestController, RoleMetadataTestController],
  providers: [TestRoleUserGuard, RolesGuard],
})
class RoleGuardTestModule {}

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

describe('Auth HTTP integration', () => {
  let app: NestFastifyApplication;
  let config: ConfigService;
  let cache: CacheService;
  let pepper: PepperService;
  let redisKeyHasher: RedisKeyHasherService;
  let authState: AuthStateService;
  let jwt: CustomJwtService;
  let captchaVerifier: ICaptchaVerifier;
  const sessionIds: string[] = [];
  const createdEmails: string[] = [];
  const signupTokenHashes: string[] = [];
  const mailQueue = { add: vi.fn().mockResolvedValue(undefined) };
  const originalThrottleLimits = {
    THROTTLE_SHORT_LIMIT: process.env.THROTTLE_SHORT_LIMIT,
    THROTTLE_DEFAULT_LIMIT: process.env.THROTTLE_DEFAULT_LIMIT,
  };

  beforeAll(async () => {
    process.env.THROTTLE_SHORT_LIMIT = '1000';
    process.env.THROTTLE_DEFAULT_LIMIT = '1000';
    const env = validateEnv(process.env);
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, RoleGuardTestModule],
    }).compile();
    const queue = moduleRef.get<Queue>(getQueueToken(QUEUE_NAMES.MAIL));
    vi.spyOn(queue, 'add').mockImplementation(async (...args) => {
      mailQueue.add(...args);
      return { id: 'test-mail-job' } as never;
    });

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      createFastifyAdapter(env),
    );
    config = app.get(ConfigService);
    await configureApp(app, env);

    await app.get(DataSource).synchronize();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    await clearThrottlerKeys(app.get<Redis>(REDIS_CLIENT));
    cache = app.get(CacheService);
    pepper = app.get(PepperService);
    redisKeyHasher = app.get(RedisKeyHasherService);
    authState = app.get(AuthStateService);
    jwt = app.get(CustomJwtService);
    captchaVerifier = app.get<ICaptchaVerifier>(CAPTCHA_VERIFIER);
  }, 30_000);

  it('composes global guards and scheduler once through AppModule', () => {
    const appProviders = Reflect.getMetadata(
      'providers',
      AppModule,
    ) as unknown[];
    const authProviders = Reflect.getMetadata(
      'providers',
      AuthModule,
    ) as unknown[];
    const appImports = Reflect.getMetadata('imports', AppModule) as unknown[];
    const databaseImports = Reflect.getMetadata(
      'imports',
      DatabaseModule,
    ) as unknown[];
    const throttlerProviders = Reflect.getMetadata(
      'providers',
      CustomThrottlerModule,
    ) as unknown[];
    const authImports = Reflect.getMetadata('imports', AuthModule) as unknown[];
    const appGuardProviders = appProviders.filter(
      (provider) =>
        typeof provider === 'object' &&
        provider !== null &&
        'provide' in provider &&
        provider.provide === APP_GUARD,
    );
    const schedulerModules = (imports: unknown[]) =>
      imports.filter(
        (moduleRef) =>
          typeof moduleRef === 'object' &&
          moduleRef !== null &&
          'module' in moduleRef &&
          moduleRef.module === ScheduleModule,
      );

    expect(appGuardProviders).toEqual([
      { provide: APP_GUARD, useExisting: CookieCsrfGuard },
      { provide: APP_GUARD, useExisting: AccessTokenGuard },
      { provide: APP_GUARD, useExisting: CustomThrottlerGuard },
    ]);
    expect(
      throttlerProviders.some(
        (provider) =>
          typeof provider === 'object' &&
          provider !== null &&
          'provide' in provider &&
          provider.provide === APP_GUARD,
      ),
    ).toBe(false);
    expect(
      authProviders.some(
        (provider) =>
          typeof provider === 'object' &&
          provider !== null &&
          'provide' in provider &&
          provider.provide === APP_GUARD,
      ),
    ).toBe(false);
    expect(authImports).not.toContain(RedisModule);
    expect(schedulerModules(appImports)).toHaveLength(1);
    expect(schedulerModules(databaseImports)).toHaveLength(0);
    expect(app.get(CookieCsrfGuard, { strict: false })).toBeInstanceOf(
      CookieCsrfGuard,
    );
    expect(app.get(AccessTokenGuard, { strict: false })).toBeInstanceOf(
      AccessTokenGuard,
    );
    expect(app.get(SchedulerRegistry, { strict: false })).toBeInstanceOf(
      SchedulerRegistry,
    );
  });

  it('allows a test route with no role metadata', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/test/role-guard/no-metadata')
      .expect(200);
  });

  it('applies class role metadata and lets handler metadata override it', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/test/role-guard/class')
      .set('x-test-user', 'true')
      .set('x-test-role', SystemRoleEnum.USER)
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/test/role-guard/handler-override')
      .set('x-test-user', 'true')
      .set('x-test-role', SystemRoleEnum.ADMIN)
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/test/role-guard/handler-override')
      .set('x-test-user', 'true')
      .set('x-test-role', SystemRoleEnum.USER)
      .expect(403);
  });

  it('returns 401 for a missing user and 403 for missing or wrong roles', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/test/role-guard/missing-user')
      .expect(401);

    await request(app.getHttpServer())
      .get('/api/v1/test/role-guard/wrong-role')
      .set('x-test-user', 'true')
      .set('x-test-role', SystemRoleEnum.USER)
      .expect(403);

    await request(app.getHttpServer())
      .get('/api/v1/test/role-guard/missing-role')
      .set('x-test-user', 'true')
      .expect(403);
  });

  afterEach(async () => {
    for (const sessionId of sessionIds.splice(0)) {
      await authState.deleteActive(sessionId);
      await app.get<Redis>(REDIS_CLIENT).del(`auth:revoked:{${sessionId}}`);
    }
    await clearThrottlerKeys(app.get<Redis>(REDIS_CLIENT));
    mailQueue.add.mockClear();
  });

  afterAll(async () => {
    if (!app) return;
    for (const tokenHash of signupTokenHashes) {
      await cache.del(tokenHash, REDIS_PREFIXES.SIGNUP_TOKEN);
      await cache.del(tokenHash, REDIS_PREFIXES.SIGNUP_CLAIM);
    }
    if (app) {
      for (const email of createdEmails) {
        const users = await app.get(DataSource).getRepository(UserEntity).find({
          where: { email },
        });
        for (const user of users) {
          await app.get(DataSource).getRepository(UserEntity).delete({
            id: user.id,
          });
        }
      }
    }
    const redisUrl = config.getOrThrow<string>('REDIS_URL');
    await app.close();
    if (originalThrottleLimits.THROTTLE_SHORT_LIMIT === undefined) {
      delete process.env.THROTTLE_SHORT_LIMIT;
    } else {
      process.env.THROTTLE_SHORT_LIMIT =
        originalThrottleLimits.THROTTLE_SHORT_LIMIT;
    }
    if (originalThrottleLimits.THROTTLE_DEFAULT_LIMIT === undefined) {
      delete process.env.THROTTLE_DEFAULT_LIMIT;
    } else {
      process.env.THROTTLE_DEFAULT_LIMIT =
        originalThrottleLimits.THROTTLE_DEFAULT_LIMIT;
    }
    const cleanupRedis = new Redis(redisUrl);
    try {
      await clearThrottlerKeys(cleanupRedis);
      await cleanupRedis.del('queue:mail:meta', 'queue:mail:stalled-check');
    } finally {
      await cleanupRedis.quit();
    }
  });

  async function seedSignupToken(email: string, userAgent: string) {
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = redisKeyHasher.digest(HashPurpose.SIGNUP_TOKEN, rawToken);
    signupTokenHashes.push(tokenHash);
    await cache.set(
      tokenHash,
      {
        email,
        uaHash: createHash('sha256').update(userAgent).digest('hex'),
      },
      {
        ttlSeconds: 900,
        namespace: REDIS_PREFIXES.SIGNUP_TOKEN,
        jitterSeconds: 0,
      },
    );
    return rawToken;
  }

  async function seedLoginUser(
    email: string,
    password: string,
    options: {
      verified?: boolean;
      status?: UserStatus;
      twoFactorEnabled?: boolean;
    } = {},
  ) {
    createdEmails.push(email);
    const dataSource = app.get(DataSource);
    const user = await app.get(UsersService).createUser(
      {
        email,
        displayName: 'Login Integration',
        locale: SupportedLanguage.EN,
        markEmailVerified: options.verified ?? true,
      },
      dataSource.manager,
    );
    const { hash, pepperVersion } = await app
      .get(HashingService)
      .hash(password);
    await app
      .get(UserCredentialRepository)
      .createCredential(
        { userId: user.id, passwordHash: hash, pepperVersion },
        dataSource.manager,
      );
    if (options.status && options.status !== UserStatus.ACTIVE) {
      await dataSource
        .getRepository(UserEntity)
        .update({ id: user.id }, { status: options.status });
    }
    if (options.twoFactorEnabled) {
      await dataSource
        .getRepository(UserEntity)
        .update({ id: user.id }, { twoFactorEnabled: true });
    }
    return user;
  }

  async function requestPasswordReset(email: string, ip: string) {
    mailQueue.add.mockClear();
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/request')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .set('X-Forwarded-For', ip)
      .send({ email });
    expect(response.status).toBe(202);

    const job = mailQueue.add.mock.calls.at(-1);
    expect(job?.[0]).toBe('send-password-reset');
    const payload = job?.[1] as { resetUrl?: string } | undefined;
    if (typeof payload?.resetUrl !== 'string') {
      throw new Error('Expected reset mail job to contain a reset URL');
    }

    const token = new URL(payload.resetUrl).searchParams.get('token');
    if (!token) throw new Error('Expected reset URL to contain a token');
    return token;
  }

  async function clearPasswordResetCooldown(email: string): Promise<void> {
    const noticeId = redisKeyHasher.digest(
      HashPurpose.OTP,
      `${email.trim().toLowerCase()}:notice:password-reset`,
    );
    await cache.del(`{${noticeId}}:cooldown`, REDIS_PREFIXES.OTP);
  }

  async function loginAndCaptureSession(
    email: string,
    password: string,
    userAgent: string,
    ip: string,
  ) {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .set('User-Agent', userAgent)
      .set('X-Forwarded-For', ip)
      .send({ email, password })
      .expect(200);
    const accessToken = response.body.data.accessToken as string;
    const claims = await jwt.verifyAccessToken(accessToken);
    sessionIds.push(claims.sid);
    return { ...claims, accessToken };
  }

  let challengeIpOctet = 100;
  function generateTotpCode(secretBase32: string, stepOffset = 0): string {
    const timestamp = Date.now() + stepOffset * 30_000;
    return new TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(secretBase32),
    }).generate({ timestamp });
  }

  async function seedTotpTwoFactorUser(
    options: { lastUsedStepOffset?: number } = {},
  ) {
    const email = `login-2fa-flow-${randomUUID()}@example.test`;
    const password = 'Login-2FA-Password-Strong-1!';
    const user = await seedLoginUser(email, password, {
      twoFactorEnabled: true,
    });
    const totpCrypto = app.get(TotpCryptoService);
    const encryption = app.get(EncryptionService);
    const totpService = app.get(TotpService);
    const dataSource = app.get(DataSource);

    const secret = totpCrypto.generateSecret();
    const { ciphertext, keyVersion } = encryption.encrypt(secret, user.id);
    const currentStep = Math.floor(Date.now() / 1000 / 30);
    const initialStep = currentStep + (options.lastUsedStepOffset ?? -5);

    const recoveryCodes = await dataSource.transaction((em) =>
      totpService.persistEnrollment(
        user.id,
        { encryptedSecret: ciphertext, keyVersion },
        initialStep,
        em,
      ),
    );

    return { email, password, user, secret, recoveryCodes };
  }

  async function startTwoFactorLogin() {
    const { email, password, user, secret, recoveryCodes } =
      await seedTotpTwoFactorUser();
    const userAgent = `login-2fa-${randomUUID()}`;
    const ip = `198.51.100.${challengeIpOctet++}`;

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .set('User-Agent', userAgent)
      .set('X-Forwarded-For', ip)
      .send({ email, password })
      .expect(200);
    return {
      email,
      password,
      userId: user.id,
      userAgent,
      ip,
      challengeId: response.body.data.challengeId as string,
      secret,
      code: generateTotpCode(secret),
      recoveryCodes,
    };
  }

  it('returns 401 without a token and no-store for the protected route', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .expect(401);

    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('rejects a valid token when its Redis key is missing', async () => {
    const token = await jwt.issueAccessToken({
      userId: randomUUID(),
      sessionId: randomUUID(),
      role: SystemRoleEnum.USER,
    });
    sessionIds.push((await jwt.verifyAccessToken(token.token)).sid);

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${token.token}`)
      .expect(401);

    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('rejects a jti mismatch with no-store', async () => {
    const token = await jwt.issueAccessToken({
      userId: randomUUID(),
      sessionId: randomUUID(),
      role: SystemRoleEnum.USER,
    });
    const claims = await jwt.verifyAccessToken(token.token);
    sessionIds.push(claims.sid);
    await authState.setActiveJtiUnlessRevoked(claims.sid, 'different-jti', 600);

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${token.token}`)
      .expect(401);

    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('rejects a revoked session even if its active jti key is recreated', async () => {
    const email = `fenced-session-${randomUUID()}@example.test`;
    createdEmails.push(email);
    const dataSource = app.get(DataSource);
    const user = await app
      .get(UsersService)
      .createUser(
        { email, displayName: 'Fenced Session', locale: SupportedLanguage.EN },
        dataSource.manager,
      );
    const refreshHash = pepper.hash(
      HashPurpose.REFRESH_TOKEN,
      randomBytes(32).toString('base64url'),
    );
    const now = Date.now();
    const session = await app.get(SessionsService).createSession(
      {
        userId: user.id,
        refreshTokenHash: refreshHash.hash,
        refreshTokenLocator: randomBytes(16).toString('base64url'),
        pepperVersion: refreshHash.version,
        expiresAt: new Date(now + 7 * 86400_000),
        absoluteExpiresAt: new Date(now + 30 * 86400_000),
        deviceInfo: {
          userAgent: 'fenced-session-test',
          ipAddress: '127.0.0.1',
          browser: 'test',
          operatingSystem: 'test',
          deviceType: DeviceTypeEnum.DESKTOP,
        },
      },
      dataSource.manager,
    );
    sessionIds.push(session.id);
    const token = await jwt.issueAccessToken({
      userId: user.id,
      sessionId: session.id,
      role: user.role,
    });

    await app
      .get(SessionsService)
      .revokeSession(session.id, SessionRevokeReason.LOGOUT);
    await app
      .get<Redis>(REDIS_CLIENT)
      .set(`auth:at:{${session.id}}`, token.jti, 'EX', 600);

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${token.token}`)
      .expect(401);

    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('returns 503 when auth-state Redis reads fail', async () => {
    const token = await jwt.issueAccessToken({
      userId: randomUUID(),
      sessionId: randomUUID(),
      role: SystemRoleEnum.USER,
    });
    const redis = app.get<Redis>(REDIS_CLIENT);
    const failure = vi
      .spyOn(redis, 'mget')
      .mockRejectedValue(new Error('forced Redis command failure'));

    try {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${token.token}`)
        .expect(503);
      expect(response.headers['cache-control']).toBe('no-store');
    } finally {
      failure.mockRestore();
    }
  });

  it('@Public() OAuth authorize redirects with #error=provider_unavailable when disabled', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/auth/oauth/google/authorize')
      .expect(302);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers.location).toBe(
      `${config.getOrThrow<string>('APP_URL')}/auth/oauth/callback#error=provider_unavailable`,
    );
  });

  it('enforces disabled-provider contracts on public OAuth routes', async () => {
    const appUrl = config.getOrThrow<string>('APP_URL');

    const callbackResponse = await request(app.getHttpServer())
      .get('/api/v1/auth/oauth/google/callback')
      .expect(302);
    expect(callbackResponse.headers['cache-control']).toBe('no-store');
    expect(callbackResponse.headers['referrer-policy']).toBe('no-referrer');
    expect(callbackResponse.headers.location).toBe(
      `${appUrl}/auth/oauth/callback#error=provider_unavailable`,
    );

    const missingOriginExchange = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .send({ code: 'test-code' })
      .expect(403);
    expect(missingOriginExchange.body.errorCode).toBe(
      ErrorCode.AUTH_ORIGIN_REQUIRED,
    );

    const disabledExchange = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .set('Origin', appUrl)
      .send({ code: 'test-code' })
      .expect(404);
    expect(disabledExchange.body.errorCode).toBe(ErrorCode.RESOURCE_NOT_FOUND);
  });

  it('enforces authentication and disabled-provider contracts on user OAuth routes', async () => {
    const email = `users-contract-${randomUUID()}@example.test`;
    const password = 'Users-Contract-Password-1!';
    await seedLoginUser(email, password);
    const appUrl = config.getOrThrow<string>('APP_URL');
    const loginResponse = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', appUrl)
      .set('User-Agent', 'users-contract-test')
      .send({ email, password })
      .expect(200);
    const accessToken = loginResponse.body.data.accessToken as string;
    const claims = await jwt.verifyAccessToken(accessToken);
    sessionIds.push(claims.sid);

    await request(app.getHttpServer())
      .get('/api/v1/users/me/oauth')
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/users/me/oauth/google/link/start')
      .set('Origin', appUrl)
      .send({ password })
      .expect(401);
    await request(app.getHttpServer())
      .delete('/api/v1/users/me/oauth/google')
      .set('Origin', appUrl)
      .send({ password })
      .expect(401);

    const missingOriginLink = await request(app.getHttpServer())
      .post('/api/v1/users/me/oauth/google/link/start')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password })
      .expect(403);
    expect(missingOriginLink.body.errorCode).toBe(
      ErrorCode.AUTH_ORIGIN_REQUIRED,
    );

    const listRes = await request(app.getHttpServer())
      .get('/api/v1/users/me/oauth')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(listRes.body.data).toEqual({ accounts: [] });

    const disabledLinkStart = await request(app.getHttpServer())
      .post('/api/v1/users/me/oauth/google/link/start')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password })
      .expect(404);
    expect(disabledLinkStart.body.errorCode).toBe(ErrorCode.RESOURCE_NOT_FOUND);

    const unlinkedDelete = await request(app.getHttpServer())
      .delete('/api/v1/users/me/oauth/google')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password })
      .expect(404);
    expect(unlinkedDelete.body.errorCode).toBe(ErrorCode.RESOURCE_NOT_FOUND);
  });

  it('rejects cookie-authenticated mutations with missing or foreign Origin', async () => {
    const cookieName = config.getOrThrow<string>('COOKIE_NAME');
    const missingOrigin = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('User-Agent', 'csrf-origin-integration-test')
      .set('Cookie', `${cookieName}=opaque`)
      .expect(403);
    const foreignOrigin = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('User-Agent', 'csrf-origin-integration-test')
      .set('Cookie', `${cookieName}=opaque`)
      .set('Origin', 'https://foreign.example')
      .expect(403);

    expect(missingOrigin.body.errorCode).toBe('AUTH_ORIGIN_REQUIRED');
    expect(foreignOrigin.body.errorCode).toBe('AUTH_ORIGIN_REQUIRED');
    expect(missingOrigin.headers['cache-control']).toBe('no-store');
    expect(foreignOrigin.headers['cache-control']).toBe('no-store');
  });

  it('keeps a missing signup token as an authentication error', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/signup/complete')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .set('Cookie', `${SIGNUP_TOKEN_COOKIE_NAME}=missing-signup-token`)
      .send({ password: 'StrongPassw0rd!Abc' })
      .expect(401);

    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('maps Redis failures in signup-token reads and claims to 503', async () => {
    const redis = app.get<Redis>(REDIS_CLIENT);
    const readFailure = vi
      .spyOn(redis, 'get')
      .mockRejectedValue(new Error('forced signup-token read failure'));
    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/signup/complete')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'signup-read-failure-agent')
        .set('Cookie', `${SIGNUP_TOKEN_COOKIE_NAME}=known-shape-token`)
        .send({ password: 'StrongPassw0rd!Abc' })
        .expect(503);
    } finally {
      readFailure.mockRestore();
    }

    const userAgent = 'signup-claim-failure-agent';
    const signupToken = await seedSignupToken(
      `claim-failure-${randomUUID()}@example.test`,
      userAgent,
    );
    const claimFailure = vi
      .spyOn(redis, 'evalsha')
      .mockRejectedValue(new Error('forced signup claim failure'));
    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/signup/complete')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', userAgent)
        .set('Cookie', `${SIGNUP_TOKEN_COOKIE_NAME}=${signupToken}`)
        .send({ password: 'StrongPassw0rd!Abc' })
        .expect(503);
    } finally {
      claimFailure.mockRestore();
    }
  });

  it.each(['request', 'verify'])(
    'maps Redis failures in OTP %s operations to 503',
    async (operation) => {
      const redis = app.get<Redis>(REDIS_CLIENT);
      const failure = vi
        .spyOn(redis, 'evalsha')
        .mockRejectedValue(new Error(`forced OTP ${operation} failure`));
      try {
        const endpoint =
          operation === 'request'
            ? '/api/v1/auth/signup/start'
            : '/api/v1/auth/signup/verify';
        const body =
          operation === 'request'
            ? { email: `${randomUUID()}@example.test` }
            : { email: `${randomUUID()}@example.test`, code: '123456' };
        const otpRequest = request(app.getHttpServer()).post(endpoint);
        if (operation === 'verify') {
          otpRequest.set('Origin', config.getOrThrow<string>('APP_URL'));
        }
        await otpRequest
          .set('User-Agent', `otp-${operation}-failure-agent`)
          .send(body)
          .expect(503);
      } finally {
        failure.mockRestore();
      }
    },
  );

  it('maps a failed signup-claim release to 503', async () => {
    const email = `release-failure-${randomUUID()}@example.test`;
    createdEmails.push(email);
    const userAgent = 'signup-release-failure-agent';
    const signupToken = await seedSignupToken(email, userAgent);
    const credentialRepository = app.get(UserCredentialRepository);
    const credentialFailure = vi
      .spyOn(credentialRepository, 'createCredential')
      .mockRejectedValue(new Error('forced credential insert failure'));
    const runScript = cache.runScript.bind(cache);
    const releaseFailure = vi
      .spyOn(cache, 'runScript')
      .mockImplementation(
        async <T>(
          script: LuaScript,
          keys: readonly string[],
          args: readonly (string | number)[] = [],
        ): Promise<T> => {
          if (script.name.includes('release-signup-token.lua')) {
            throw new RedisUnavailableError(
              'script',
              new Error('forced signup claim release failure'),
            );
          }
          return runScript<T>(script, keys, args);
        },
      );

    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/signup/complete')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', userAgent)
        .set('Cookie', `${SIGNUP_TOKEN_COOKIE_NAME}=${signupToken}`)
        .send({ password: 'StrongPassw0rd!Abc' })
        .expect(503);
    } finally {
      credentialFailure.mockRestore();
      releaseFailure.mockRestore();
    }

    await expect(
      app.get(DataSource).getRepository(UserEntity).findOneBy({ email }),
    ).resolves.toBeNull();
  });

  it('sets and clears refresh cookies with the expected attributes and no-store', async () => {
    const email = `http-signup-${randomUUID()}@example.test`;
    createdEmails.push(email);
    const userAgent = 'Stage5 Integration Browser/1.0';
    const signupToken = randomBytes(32).toString('base64url');
    const tokenHash = redisKeyHasher.digest(
      HashPurpose.SIGNUP_TOKEN,
      signupToken,
    );
    signupTokenHashes.push(tokenHash);
    await cache.set(
      tokenHash,
      {
        email,
        uaHash: createHash('sha256').update(userAgent).digest('hex'),
      },
      {
        ttlSeconds: 900,
        namespace: REDIS_PREFIXES.SIGNUP_TOKEN,
        jitterSeconds: 0,
      },
    );

    const appUrl = config.getOrThrow<string>('APP_URL');
    const signupResponse = await request(app.getHttpServer())
      .post('/api/v1/auth/signup/complete')
      .set('Origin', appUrl)
      .set('User-Agent', userAgent)
      .set('Cookie', `${SIGNUP_TOKEN_COOKIE_NAME}=${signupToken}`)
      .send({ password: 'StrongPassw0rd!Abc' })
      .expect(201);
    expect(signupResponse.headers['cache-control']).toBe('no-store');

    const signupCookies = signupResponse.headers['set-cookie'] as unknown as string[];
    const refreshCookieName = config.getOrThrow<string>('COOKIE_NAME');
    const refreshCookie = signupCookies.find((value) =>
      value.startsWith(`${refreshCookieName}=`),
    );
    const clearedSignupCookie = signupCookies.find((value) =>
      value.startsWith(`${SIGNUP_TOKEN_COOKIE_NAME}=`),
    );
    expect(refreshCookie).toBeDefined();
    expect(clearedSignupCookie).toBeDefined();
    expect(refreshCookie).toMatch(/HttpOnly/i);
    expect(refreshCookie).toMatch(/Secure/i);
    expect(refreshCookie).toMatch(/SameSite=Lax/i);
    expect(refreshCookie).toMatch(/Path=\/(?:;|$)/i);
    expect(refreshCookie).toMatch(/Max-Age=\d+/i);
    expect(clearedSignupCookie).toMatch(/HttpOnly/i);
    expect(clearedSignupCookie).toMatch(/Secure/i);
    expect(clearedSignupCookie).toMatch(/SameSite=Strict/i);
    expect(clearedSignupCookie).toMatch(/Path=\/(?:;|$)/i);

    const accessToken = signupResponse.body.data.accessToken as string;
    const claims = await jwt.verifyAccessToken(accessToken);
    sessionIds.push(claims.sid);
    if (!refreshCookie) throw new Error('Refresh cookie was not set');
    const refreshResponse = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Origin', appUrl)
      .set('User-Agent', userAgent)
      .set('Cookie', refreshCookie.split(';', 1)[0])
      .expect(200);
    expect(refreshResponse.headers['cache-control']).toBe('no-store');
    const refreshedCookies = refreshResponse.headers['set-cookie'] as unknown as string[];
    const rotatedRefreshCookie = refreshedCookies.find((value) =>
      value.startsWith(`${refreshCookieName}=`),
    );
    expect(rotatedRefreshCookie).toBeDefined();
    expect(rotatedRefreshCookie).toMatch(/Path=\/(?:;|$)/i);
    if (!rotatedRefreshCookie)
      throw new Error('Refresh cookie was not rotated');
    const refreshedAccessToken = refreshResponse.body.data
      .accessToken as string;
    const refreshedClaims = await jwt.verifyAccessToken(refreshedAccessToken);
    expect(refreshedClaims.sid).toBe(claims.sid);
    const sessionsRepository = app
      .get(DataSource)
      .getRepository(UserSessionEntity);
    const refreshedSession = await sessionsRepository.findOneByOrFail({
      id: claims.sid,
    });
    expect(refreshedSession.lastUsedAt).toBeInstanceOf(Date);

    const logoutResponse = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${refreshedAccessToken}`)
      .set('Cookie', rotatedRefreshCookie.split(';', 1)[0])
      .expect(204);

    expect(logoutResponse.headers['cache-control']).toBe('no-store');
    const clearedRefreshCookie = (
      logoutResponse.headers['set-cookie'] as unknown as string[]
    ).find((value) => value.startsWith(`${refreshCookieName}=`));
    expect(clearedRefreshCookie).toBeDefined();
    expect(clearedRefreshCookie).toMatch(/HttpOnly/i);
    expect(clearedRefreshCookie).toMatch(/Secure/i);
    expect(clearedRefreshCookie).toMatch(/SameSite=Lax/i);
    expect(clearedRefreshCookie).toMatch(/Path=\/(?:;|$)/i);
    expect(clearedRefreshCookie).toMatch(/Max-Age=0/i);
    const loggedOutSession = await sessionsRepository.findOneByOrFail({
      id: claims.sid,
    });
    expect(loggedOutSession.revokedBy).toBe(claims.sub);
  });

  it('returns indistinguishable signup-start and invalid-code responses for registered emails', async () => {
    const registeredEmail = `registered-${randomUUID()}@example.test`;
    const unregisteredEmail = `unregistered-${randomUUID()}@example.test`;
    createdEmails.push(registeredEmail);
    await app
      .get(UsersService)
      .createUser(
        {
          email: registeredEmail,
          displayName: 'Existing',
          locale: SupportedLanguage.EN,
        },
        app.get(DataSource).manager,
      );

    const registeredStart = await request(app.getHttpServer())
      .post('/api/v1/auth/signup/start')
      .set('User-Agent', 'signup-enumeration-test')
      .send({ email: registeredEmail })
      .expect(202);
    const unregisteredStart = await request(app.getHttpServer())
      .post('/api/v1/auth/signup/start')
      .set('User-Agent', 'signup-enumeration-test')
      .send({ email: unregisteredEmail })
      .expect(202);
    expect(registeredStart.body.data).toEqual(unregisteredStart.body.data);

    const verify = (email: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/signup/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'signup-enumeration-test')
        .send({ email, code: '000000' });
    const registeredVerify = await verify(registeredEmail).expect(400);
    const unregisteredVerify = await verify(unregisteredEmail).expect(400);
    expect(registeredVerify.body).toMatchObject({
      success: false,
      errorCode: unregisteredVerify.body.errorCode,
      message: unregisteredVerify.body.message,
      statusCode: unregisteredVerify.body.statusCode,
    });
  });

  it('throttles repeated OTP verification attempts with HTTP 429', async () => {
    const email = `otp-throttle-${randomUUID()}@example.test`;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/signup/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'otp-throttle-integration-test')
        .send({ email, code: '000000' })
        .expect(400);
    }

    await request(app.getHttpServer())
      .post('/api/v1/auth/signup/verify')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .set('User-Agent', 'otp-throttle-integration-test')
      .send({ email, code: '000000' })
      .expect(429);
  });

  it('throttles login by identifier before password verification', async () => {
    const email = `login-throttle-${randomUUID()}@example.test`;
    const hashing = app.get(HashingService);
    const verify = vi.spyOn(hashing, 'verify');

    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const response = await request(app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', 'login-throttle-integration-test')
          .set('X-Forwarded-For', '198.51.100.27')
          .send({ email, password: 'not-the-password' })
          .expect(401);
        if (attempt === 0) {
          expect(response.headers).toHaveProperty(
            'x-ratelimit-limit-authloginidentifier',
          );
          expect(response.headers).not.toHaveProperty(
            'x-ratelimit-limit-authsignupidentifier',
          );
        }
      }

      const verifyCallsBeforeLimit = verify.mock.calls.length;
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'login-throttle-integration-test')
        .set('X-Forwarded-For', '198.51.100.27')
        .send({ email, password: 'not-the-password' })
        .expect(429);

      expect(verify).toHaveBeenCalledTimes(verifyCallsBeforeLimit);
    } finally {
      verify.mockRestore();
    }
  });

  it('throttles login by IP even when every identifier is different', async () => {
    const requestForAttempt = (email: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'login-ip-throttle-integration-test')
        .set('X-Forwarded-For', '198.51.100.29')
        .send({ email, password: 'not-the-password' });

    for (let attempt = 0; attempt < 20; attempt += 1) {
      await requestForAttempt(`invalid-${attempt}-${randomUUID()}`).expect(400);
    }
    await requestForAttempt(`invalid-final-${randomUUID()}`).expect(429);
  });

  it('requires an allowed Origin for login before setting its cookie', async () => {
    const missingOrigin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('User-Agent', 'login-origin-integration-test')
      .set('X-Forwarded-For', '198.51.100.28')
      .send({ email: `origin-${randomUUID()}@example.test`, password: 'bad' })
      .expect(403);

    expect(missingOrigin.body.errorCode).toBe('AUTH_ORIGIN_REQUIRED');
    expect(missingOrigin.headers['set-cookie']).toBeUndefined();

    const foreignOrigin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('User-Agent', 'login-origin-integration-test')
      .set('X-Forwarded-For', '198.51.100.29')
      .set('Origin', 'https://foreign.example')
      .send({ email: `origin-${randomUUID()}@example.test`, password: 'bad' })
      .expect(403);

    expect(foreignOrigin.body.errorCode).toBe('AUTH_ORIGIN_REQUIRED');
    expect(foreignOrigin.headers['set-cookie']).toBeUndefined();
  });

  it('requires CAPTCHA on login, signup start, and password-reset requests when verification rejects', async () => {
    const verify = vi
      .spyOn(captchaVerifier, 'verify')
      .mockResolvedValue(false);

    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .send({ email: 'captcha@example.test', password: 'Strong!Pass123' })
        .expect(403);

      await request(app.getHttpServer())
        .post('/api/v1/auth/signup/start')
        .send({ email: 'captcha-signup@example.test' })
        .expect(403);

      await request(app.getHttpServer())
        .post('/api/v1/auth/password-reset/request')
        .send({ email: 'captcha-reset@example.test' })
        .expect(403);

      expect(verify).toHaveBeenNthCalledWith(1, undefined, expect.any(String));
      expect(verify).toHaveBeenNthCalledWith(2, undefined, expect.any(String));
      expect(verify).toHaveBeenNthCalledWith(3, undefined, expect.any(String));

      await request(app.getHttpServer())
        .post('/api/v1/auth/signup/start')
        .send({
          email: 'captcha-token@example.test',
          'cf-turnstile-response': 'invalid-token',
        })
        .expect(403);
      expect(verify).toHaveBeenLastCalledWith(
        'invalid-token',
        expect.any(String),
      );
    } finally {
      verify.mockRestore();
    }
  });

  it('creates one session and stores only a peppered refresh-token hash on login', async () => {
    const email = `login-success-${randomUUID()}@example.test`;
    const password = 'Login-Password-Strong-1!';
    const user = await seedLoginUser(email, password);
    const authEventSpy = vi.spyOn(AppLogger.prototype, 'authEvent');
    let logs = '';

    let response: Response | undefined;
    try {
      response = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'login-success-integration-test')
        .set('X-Forwarded-For', '198.51.100.22')
        .send({ email, password })
        .expect(200);
      logs = JSON.stringify(authEventSpy.mock.calls);
    } finally {
      authEventSpy.mockRestore();
    }

    const accessToken = response.body.data.accessToken as string;
    const claims = await jwt.verifyAccessToken(accessToken);
    sessionIds.push(claims.sid);
    const sessionsRepository = app
      .get(DataSource)
      .getRepository(UserSessionEntity);
    const sessions = await sessionsRepository.find({
      where: { userId: user.id },
    });
    expect(sessions).toHaveLength(1);
    const session = sessions[0];
    expect(session.refreshTokenHash).toBeInstanceOf(Buffer);

    const refreshCookieName = config.getOrThrow<string>('COOKIE_NAME');
    const cookies = response.headers['set-cookie'] as unknown as string[];
    const refreshCookie = cookies.find((value) =>
      value.startsWith(`${refreshCookieName}=`),
    );
    expect(refreshCookie).toBeDefined();
    expect(refreshCookie).toMatch(/HttpOnly/i);
    expect(refreshCookie).toMatch(/Secure/i);
    expect(refreshCookie).toMatch(/SameSite=Lax/i);
    expect(refreshCookie).toMatch(/Path=\/(?:;|$)/i);
    if (!refreshCookie) throw new Error('Refresh cookie was not set');
    const rawRefreshToken = refreshCookie.split(';', 1)[0].split('=', 2)[1];
    const [locator, secret] = rawRefreshToken.split('.');
    expect(session.refreshTokenLocator).toBe(locator);
    expect(
      pepper.verify(
        HashPurpose.REFRESH_TOKEN,
        secret,
        session.refreshTokenHash,
        session.pepperVersion,
      ),
    ).toBe(true);
    await expect(authState.getActiveJti(session.id)).resolves.toBe(claims.jti);

    expect(logs).toContain('auth.login_success');
    expect(logs).not.toContain(email);
    expect(logs).not.toContain(password);
    expect(logs).not.toContain(rawRefreshToken);
    expect(logs).not.toContain(accessToken);
  });

  it('starts TOTP login without issuing a session, sending OTP mail, or resetting failures', async () => {
    const { email, password, user } = await seedTotpTwoFactorUser();
    const loginAttempts = app.get(LoginAttemptService);
    await loginAttempts.recordFailure(email);

    try {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'login-2fa-integration-test')
        .set('X-Forwarded-For', '198.51.100.29')
        .send({ email, password })
        .expect(200);

      const sessions = await app
        .get(DataSource)
        .getRepository(UserSessionEntity)
        .find({ where: { userId: user.id } });
      expect(sessions).toHaveLength(0);
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.body.data).toMatchObject({
        requiresVerification: true,
        challengeId: expect.any(String),
        expiresAt: expect.any(String),
      });
      expect(response.body.data).not.toHaveProperty('accessToken');
      expect(response.body.data).not.toHaveProperty('method');
      const challengeId = response.body.data.challengeId as string;
      const challengeDigest = redisKeyHasher.digest(
        HashPurpose.LOGIN_CHALLENGE,
        challengeId,
      );
      const challengeState = await cache.get<Record<string, unknown>>(
        `{${challengeDigest}}:login-challenge-state`,
        REDIS_PREFIXES.AUTH,
      );
      expect(challengeState).toEqual({
        userId: user.id,
        userAgentHash: createHash('sha256')
          .update('login-2fa-integration-test')
          .digest('hex'),
        issuedAt: expect.any(String),
      });
      expect(
        await cache.ttl(
          `{${challengeDigest}}:login-challenge-state`,
          REDIS_PREFIXES.AUTH,
        ),
      ).toBeGreaterThan(0);
      expect(mailQueue.add).not.toHaveBeenCalled();
      expect(response.body.message).toBe(
        'Enter the verification code from your authenticator app.',
      );
      await expect(loginAttempts.recordFailure(email)).resolves.toMatchObject({
        failures: 2,
        locked: false,
      });
    } finally {
      await loginAttempts.reset(email);
    }
  });

  it('isolates scoped OTPs in Redis and preserves unscoped verification for non-2FA flows', async () => {
    const enqueueOtp = vi
      .spyOn(app.get(MailProducer), 'enqueueOtpEmail')
      .mockResolvedValue(undefined);
    const otpService = app.get(OtpService);
    const email = `otp-scope-${randomUUID()}@example.test`;
    const requestScopedOtp = (scopeId?: string) =>
      Reflect.apply(otpService.requestOTP, otpService, [
        email,
        OTPTypeEnum.UPDATE_EMAIL,
        undefined,
        scopeId,
      ]);
    const verifyScopedOtp = (code: string, scopeId?: string) =>
      Reflect.apply(otpService.verifyOTP, otpService, [
        email,
        code,
        OTPTypeEnum.UPDATE_EMAIL,
        scopeId,
      ]);

    try {
      await requestScopedOtp('challenge-one');
      const scopedCode = enqueueOtp.mock.calls[0][0].OTP;

      await expect(verifyScopedOtp(scopedCode)).rejects.toMatchObject({
        code: ErrorCode.OTP_EXPIRED,
      });

      await expect(
        verifyScopedOtp(scopedCode, 'challenge-two'),
      ).rejects.toMatchObject({ code: ErrorCode.OTP_EXPIRED });
      await expect(
        verifyScopedOtp(scopedCode, 'challenge-one'),
      ).resolves.toBeUndefined();

      const unscopedEmail = `otp-unscoped-${randomUUID()}@example.test`;
      await otpService.requestOTP(unscopedEmail, OTPTypeEnum.UPDATE_EMAIL);
      const unscopedCode = enqueueOtp.mock.calls[1][0].OTP;
      await expect(
        otpService.verifyOTP(
          unscopedEmail,
          unscopedCode,
          OTPTypeEnum.UPDATE_EMAIL,
        ),
      ).resolves.toBeUndefined();
    } finally {
      enqueueOtp.mockRestore();
    }
  });

  it('verifies a TOTP login challenge before creating one session and setting its refresh cookie', async () => {
    const fixedMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedMs);
    try {
      const challenge = await startTwoFactorLogin();
      await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'different-login-device')
        .set('X-Forwarded-For', challenge.ip)
        .send({ challengeId: challenge.challengeId, code: challenge.code })
        .expect(401);
      await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', challenge.userAgent)
        .set('X-Forwarded-For', challenge.ip)
        .send({ challengeId: challenge.challengeId, code: '000000' })
        .expect(400);

      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', challenge.userAgent)
        .set('X-Forwarded-For', challenge.ip)
        .send({ challengeId: challenge.challengeId, code: challenge.code })
        .expect(200);
      const claims = await jwt.verifyAccessToken(
        response.body.data.accessToken as string,
      );
      sessionIds.push(claims.sid);

      const sessions = await app
        .get(DataSource)
        .getRepository(UserSessionEntity)
        .find({ where: { userId: challenge.userId } });
      expect(sessions).toHaveLength(1);
      expect(sessions[0].refreshTokenHash).toBeTruthy();
      expect(sessions[0].refreshTokenLocator).toBeTruthy();
      expect(await authState.getActiveJti(sessions[0].id)).toBe(claims.jti);

      const cookie = (response.headers['set-cookie'] as unknown as string[]).find(
        (value) =>
          value.startsWith(`${config.getOrThrow<string>('COOKIE_NAME')}=`),
      );
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/Secure/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toMatch(/Path=\/(?:;|$)/i);
      expect(response.body.message).toBe(
        'Login verification completed successfully.',
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('returns 404 for removed Email-OTP 2FA routes', async () => {
    const email = `removed-routes-${randomUUID()}@example.test`;
    const password = 'Removed-Routes-Password-1!';
    await seedLoginUser(email, password);
    const session = await loginAndCaptureSession(
      email,
      password,
      'removed-routes-device',
      '198.51.100.180',
    );

    await request(app.getHttpServer())
      .post('/api/v1/auth/login/resend')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .set('X-Forwarded-For', '198.51.100.180')
      .send({ challengeId: randomUUID() })
      .expect(404);

    await request(app.getHttpServer())
      .post('/api/v1/users/me/two-factor/enable/request')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('X-Forwarded-For', '198.51.100.180')
      .send({ password })
      .expect(404);

    await request(app.getHttpServer())
      .patch('/api/v1/users/me/two-factor/enable/confirm')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('X-Forwarded-For', '198.51.100.180')
      .send({ code: '123456' })
      .expect(404);

    await request(app.getHttpServer())
      .patch('/api/v1/users/me/two-factor/disable')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('X-Forwarded-For', '198.51.100.180')
      .send({ password })
      .expect(404);
  });

  it('fails closed without incrementing LoginAttemptService when two_factor_enabled=true lacks TOTP credential row', async () => {
    const email = `fail-closed-${randomUUID()}@example.test`;
    const password = 'Fail-Closed-Password-1!';
    await seedLoginUser(email, password, { twoFactorEnabled: true });

    const loginAttempts = app.get(LoginAttemptService);
    const spyRecord = vi.spyOn(loginAttempts, 'recordFailure');
    try {
      const loginRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'fail-closed-ua')
        .set('X-Forwarded-For', '198.51.100.181')
        .send({ email, password })
        .expect(401);
      expect(loginRes.body.errorCode).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
      expect(spyRecord).not.toHaveBeenCalled();

      // Deleting credential row after challenge creation also fails closed on verify and recovery
      const challenge = await startTwoFactorLogin();
      await app
        .get(DataSource)
        .getRepository(UserTotpCredentialEntity)
        .delete({ userId: challenge.userId });

      await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', challenge.userAgent)
        .set('X-Forwarded-For', challenge.ip)
        .send({ challengeId: challenge.challengeId, code: challenge.code })
        .expect(401);

      await request(app.getHttpServer())
        .post('/api/v1/auth/login/recovery')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', challenge.userAgent)
        .set('X-Forwarded-For', challenge.ip)
        .send({
          challengeId: challenge.challengeId,
          recoveryCode: challenge.recoveryCodes[0],
        })
        .expect(401);
    } finally {
      spyRecord.mockRestore();
    }
  });

  it('allows at most one session from concurrent login challenge verification', async () => {
    const fixedMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedMs);
    try {
      const challenge = await startTwoFactorLogin();
      const verify = () =>
        request(app.getHttpServer())
          .post('/api/v1/auth/login/verify')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', challenge.userAgent)
          .set('X-Forwarded-For', challenge.ip)
          .send({ challengeId: challenge.challengeId, code: challenge.code });

      const responses = await Promise.all([verify(), verify()]);
      expect(
        responses
          .map((response) => response.status)
          .sort((left, right) => left - right),
      ).toEqual([200, 401]);
      const successfulResponse = responses.find(
        (response) => response.status === 200,
      );
      if (!successfulResponse) throw new Error('Expected one successful verify');
      const claims = await jwt.verifyAccessToken(
        successfulResponse.body.data.accessToken as string,
      );
      sessionIds.push(claims.sid);

      const sessions = await app
        .get(DataSource)
        .getRepository(UserSessionEntity)
        .find({ where: { userId: challenge.userId } });
      expect(sessions).toHaveLength(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('rolls back last_used_step and keeps challenge reusable when createSessionWithin fails', async () => {
    const fixedMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedMs);
    try {
      const challenge = await startTwoFactorLogin();
      const beforeCred = await app
        .get(DataSource)
        .getRepository(UserTotpCredentialEntity)
        .findOneByOrFail({ userId: challenge.userId });

      const sessionIssuer = app.get(AuthSessionIssuer);
      const forceFailure = vi
        .spyOn(sessionIssuer, 'createSessionWithin')
        .mockRejectedValueOnce(new Error('forced session tx failure'));

      await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', challenge.userAgent)
        .set('X-Forwarded-For', challenge.ip)
        .send({ challengeId: challenge.challengeId, code: challenge.code })
        .expect(500);
      forceFailure.mockRestore();

      const afterRollbackCred = await app
        .get(DataSource)
        .getRepository(UserTotpCredentialEntity)
        .findOneByOrFail({ userId: challenge.userId });
      expect(afterRollbackCred.lastUsedStep).toBe(beforeCred.lastUsedStep);

      // Same code + challenge still succeeds on retry
      const retryRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', challenge.userAgent)
        .set('X-Forwarded-For', challenge.ip)
        .send({ challengeId: challenge.challengeId, code: challenge.code })
        .expect(200);
      const claims = await jwt.verifyAccessToken(
        retryRes.body.data.accessToken as string,
      );
      sessionIds.push(claims.sid);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('supports single-use recovery login, enforces Origin, preserves existing sessions, and decouples recovery lock from TOTP lock', async () => {
    const fixedMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedMs);
    try {
      const { email, password, user, secret, recoveryCodes } =
        await seedTotpTwoFactorUser();
      const loginAt = async (ua: string, ip: string) => {
        const res = await request(app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', ua)
          .set('X-Forwarded-For', ip)
          .send({ email, password })
          .expect(200);
        return res.body.data.challengeId as string;
      };

      // Establish an existing active session first via TOTP
      const firstChallengeId = await loginAt('totp-device-1', '198.51.100.185');
      const firstSessionRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'totp-device-1')
        .set('X-Forwarded-For', '198.51.100.185')
        .send({ challengeId: firstChallengeId, code: generateTotpCode(secret) })
        .expect(200);
      const firstClaims = await jwt.verifyAccessToken(
        firstSessionRes.body.data.accessToken as string,
      );
      sessionIds.push(firstClaims.sid);

      // Origin required on /auth/login/recovery
      const recoveryChallengeId = await loginAt(
        'recovery-device',
        '198.51.100.186',
      );
      await request(app.getHttpServer())
        .post('/api/v1/auth/login/recovery')
        .set('User-Agent', 'recovery-device')
        .set('X-Forwarded-For', '198.51.100.186')
        .send({
          challengeId: recoveryChallengeId,
          recoveryCode: recoveryCodes[0],
        })
        .expect(403);

      // Concurrent double recovery-code submission produces at most one session
      const recoveryResponses = await Promise.all([
        request(app.getHttpServer())
          .post('/api/v1/auth/login/recovery')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', 'recovery-device')
          .set('X-Forwarded-For', '198.51.100.186')
          .send({
            challengeId: recoveryChallengeId,
            recoveryCode: recoveryCodes[0],
          }),
        request(app.getHttpServer())
          .post('/api/v1/auth/login/recovery')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', 'recovery-device')
          .set('X-Forwarded-For', '198.51.100.186')
          .send({
            challengeId: recoveryChallengeId,
            recoveryCode: recoveryCodes[0],
          }),
      ]);
      expect(
        recoveryResponses.map((r) => r.status).sort((a, b) => a - b),
      ).toEqual([200, 401]);
      const okRecovery = recoveryResponses.find((r) => r.status === 200)!;
      const recoveryClaims = await jwt.verifyAccessToken(
        okRecovery.body.data.accessToken as string,
      );
      sessionIds.push(recoveryClaims.sid);

      // Existing TOTP session remains active; notice enqueued with remainingCodesCount=9
      await expect(authState.getActiveJti(firstClaims.sid)).resolves.toBe(
        firstClaims.jti,
      );
      expect(mailQueue.add).toHaveBeenCalledWith(
        'send-two-factor-notice',
        expect.objectContaining({
          email,
          variant: 'recovery_used',
          remainingCodesCount: 9,
        }),
        expect.any(Object),
      );

      // Lock TOTP across /auth/login/verify and /users/me/2fa/disable; recovery login still works!
      const lockChallengeId = await loginAt('lock-device', '198.51.100.187');
      for (let i = 0; i < 4; i++) {
        await request(app.getHttpServer())
          .post('/api/v1/auth/login/verify')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', 'lock-device')
          .set('X-Forwarded-For', `198.51.100.${188 + i}`)
          .send({ challengeId: lockChallengeId, code: '000000' })
          .expect(400);
      }
      // 5th failure hits via authenticated /users/me/2fa/disable -> locks shared TOTP key (429)
      await request(app.getHttpServer())
        .patch('/api/v1/users/me/2fa/disable')
        .set('Authorization', `Bearer ${firstSessionRes.body.data.accessToken}`)
        .set('X-Forwarded-For', '198.51.100.193')
        .send({ password, code: '000000' })
        .expect(429);

      // TOTP verify is now locked (429), even on a newly minted challenge
      const freshChallengeId = await loginAt(
        'fresh-device',
        '198.51.100.194',
      );
      await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'fresh-device')
        .set('X-Forwarded-For', '198.51.100.194')
        .send({
          challengeId: freshChallengeId,
          code: generateTotpCode(secret, 1),
        })
        .expect(429);

      // Recovery code login is NOT blocked by TOTP lock!
      const recRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login/recovery')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'fresh-device')
        .set('X-Forwarded-For', '198.51.100.194')
        .send({
          challengeId: freshChallengeId,
          recoveryCode: recoveryCodes[1],
        })
        .expect(200);
      sessionIds.push(
        (await jwt.verifyAccessToken(recRes.body.data.accessToken as string))
          .sid,
      );
      expect(
        await app
          .get(DataSource)
          .getRepository(UserRecoveryCodeEntity)
          .count({ where: { userId: user.id } }),
      ).toBe(10);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('requires an allowed Origin on login verification', async () => {
    const challenge = await startTwoFactorLogin();
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login/verify')
      .set('User-Agent', challenge.userAgent)
      .set('X-Forwarded-For', challenge.ip)
      .send({ challengeId: challenge.challengeId, code: challenge.code })
      .expect(403);

    expect(response.body.errorCode).toBe('AUTH_ORIGIN_REQUIRED');
    await expect(
      app
        .get(DataSource)
        .getRepository(UserSessionEntity)
        .count({
          where: { userId: challenge.userId },
        }),
    ).resolves.toBe(0);
  });

  it('returns 503 without a cookie and compensates a 2FA session on Redis activation failure', async () => {
    const challenge = await startTwoFactorLogin();
    const failure = vi
      .spyOn(authState, 'setActiveJtiUnlessRevoked')
      .mockRejectedValue(
        new AuthStateRedisError('write', new Error('forced Redis failure')),
      );

    let response: Response | undefined;
    try {
      response = await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', challenge.userAgent)
        .set('X-Forwarded-For', challenge.ip)
        .send({ challengeId: challenge.challengeId, code: challenge.code })
        .expect(503);
    } finally {
      failure.mockRestore();
    }

    if (!response) throw new Error('Expected the failed verify response');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.body.data).toBeUndefined();
    const sessions = await app
      .get(DataSource)
      .getRepository(UserSessionEntity)
      .find({ where: { userId: challenge.userId } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0].revokedAt).toBeInstanceOf(Date);
    expect(sessions[0].revokeReason).toBe(
      SessionRevokeReason.SUSPICIOUS_ACTIVITY,
    );
  });

  it('throttles by challenge ID without blocking a different challenge', async () => {
    await clearThrottlerKeys(app.get<Redis>(REDIS_CLIENT));
    const challengeId = randomBytes(32).toString('base64url');
    const submit = (id: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'challenge-throttle-test')
        .set('X-Forwarded-For', '198.51.100.99')
        .send({ challengeId: id, code: '000000' });

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push((await submit(challengeId)).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    await submit(randomBytes(32).toString('base64url')).expect(401);
  });

  it('returns the same 401 response for unknown, wrong-password, suspended and unverified users', async () => {
    const password = 'Login-Password-Strong-2!';
    const activeEmail = `login-active-${randomUUID()}@example.test`;
    const suspendedEmail = `login-suspended-${randomUUID()}@example.test`;
    const unverifiedEmail = `login-unverified-${randomUUID()}@example.test`;
    await seedLoginUser(activeEmail, password);
    await seedLoginUser(suspendedEmail, password, {
      status: UserStatus.SUSPENDED,
    });
    await seedLoginUser(unverifiedEmail, password, { verified: false });

    const attempt = async (email: string, presentedPassword: string) => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', `login-uniform-${email}`)
        .set('X-Forwarded-For', '198.51.100.21')
        .send({ email, password: presentedPassword })
        .expect(401);
      return {
        status: response.status,
        errorCode: response.body.errorCode,
        message: response.body.message,
        path: response.body.path,
        success: response.body.success,
      };
    };

    const unknown = await attempt(
      `missing-${randomUUID()}@example.test`,
      password,
    );
    const wrongPassword = await attempt(activeEmail, 'different-password');
    const suspended = await attempt(suspendedEmail, password);
    const unverified = await attempt(unverifiedEmail, password);

    expect(wrongPassword).toEqual(unknown);
    expect(suspended).toEqual(unknown);
    expect(unverified).toEqual(unknown);
  });

  it('returns 503 without a cookie and compensates the session when auth-state Redis fails', async () => {
    const email = `login-redis-failure-${randomUUID()}@example.test`;
    const password = 'Login-Password-Strong-3!';
    const user = await seedLoginUser(email, password);
    const failure = vi
      .spyOn(authState, 'setActiveJtiUnlessRevoked')
      .mockRejectedValue(
        new AuthStateRedisError('write', new Error('forced Redis failure')),
      );

    try {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'login-redis-failure-integration-test')
        .set('X-Forwarded-For', '198.51.100.23')
        .send({ email, password })
        .expect(503);

      expect(response.headers['set-cookie']).toBeUndefined();
    } finally {
      failure.mockRestore();
    }

    const sessions = await app
      .get(DataSource)
      .getRepository(UserSessionEntity)
      .find({ where: { userId: user.id } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0].revokedAt).toBeInstanceOf(Date);
    expect(sessions[0].revokeReason).toBe(
      SessionRevokeReason.SUSPICIOUS_ACTIVITY,
    );
  });

  it('creates independent sessions for concurrent logins', async () => {
    const email = `login-concurrent-${randomUUID()}@example.test`;
    const password = 'Login-Password-Strong-4!';
    const user = await seedLoginUser(email, password);
    const login = (userAgent: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', userAgent)
        .set('X-Forwarded-For', '198.51.100.24')
        .send({ email, password });

    const [first, second] = await Promise.all([
      login('login-concurrent-one'),
      login('login-concurrent-two'),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const firstClaims = await jwt.verifyAccessToken(
      first.body.data.accessToken as string,
    );
    const secondClaims = await jwt.verifyAccessToken(
      second.body.data.accessToken as string,
    );
    expect(firstClaims.sid).not.toBe(secondClaims.sid);
    sessionIds.push(firstClaims.sid, secondClaims.sid);
    const activeSessions = (
      await app
        .get(DataSource)
        .getRepository(UserSessionEntity)
        .find({ where: { userId: user.id } })
    ).filter((session) => session.revokedAt === null);
    expect(activeSessions).toHaveLength(2);
  });

  it('revokes the oldest active session through the standard path when over the limit', async () => {
    const email = `login-session-limit-${randomUUID()}@example.test`;
    const password = 'Login-Password-Strong-5!';
    const user = await seedLoginUser(email, password);
    const dataSource = app.get(DataSource);
    const now = Date.now();
    const oldestSessionIds: string[] = [];

    for (let index = 0; index < 10; index += 1) {
      const refreshSecret = randomBytes(32).toString('base64url');
      const refreshHash = pepper.hash(HashPurpose.REFRESH_TOKEN, refreshSecret);
      const session = await app.get(SessionsService).createSession(
        {
          userId: user.id,
          refreshTokenHash: refreshHash.hash,
          refreshTokenLocator: randomBytes(16).toString('base64url'),
          pepperVersion: refreshHash.version,
          expiresAt: new Date(now + 7 * 86400_000),
          absoluteExpiresAt: new Date(now + 30 * 86400_000),
          deviceInfo: {
            userAgent: `old-login-session-${index}`,
            ipAddress: '127.0.0.1',
            browser: 'test',
            operatingSystem: 'test',
            deviceType: DeviceTypeEnum.DESKTOP,
          },
        },
        dataSource.manager,
      );
      oldestSessionIds.push(session.id);
      sessionIds.push(session.id);
      await dataSource
        .getRepository(UserSessionEntity)
        .update(
          { id: session.id },
          { createdAt: new Date(now - (10 - index) * 1000) },
        );
      const accessToken = await jwt.issueAccessToken({
        userId: user.id,
        sessionId: session.id,
        role: user.role,
      });
      await authState.setActiveJtiUnlessRevoked(
        session.id,
        accessToken.jti,
        600,
      );
    }

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .set('User-Agent', 'login-session-limit-integration-test')
      .set('X-Forwarded-For', '198.51.100.25')
      .send({ email, password })
      .expect(200);
    const claims = await jwt.verifyAccessToken(
      response.body.data.accessToken as string,
    );
    sessionIds.push(claims.sid);

    const oldest = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: oldestSessionIds[0] });
    expect(oldest.revokedAt).toBeInstanceOf(Date);
    expect(oldest.revokeReason).toBe(SessionRevokeReason.MAX_SESSIONS_EXCEEDED);
    expect(oldest.revokedBy).toBe(user.id);
    await expect(authState.getActiveJti(oldest.id)).resolves.toBeNull();
    const activeSessions = (
      await dataSource
        .getRepository(UserSessionEntity)
        .find({ where: { userId: user.id } })
    ).filter((session) => session.revokedAt === null);
    expect(activeSessions).toHaveLength(10);
  });

  it('keeps the active session limit under concurrent login eviction races', async () => {
    const email = `login-concurrent-limit-${randomUUID()}@example.test`;
    const password = 'Login-Password-Strong-6!';
    const user = await seedLoginUser(email, password);
    const dataSource = app.get(DataSource);
    const maxActive = config.getOrThrow<number>('MAX_ACTIVE_SESSIONS');
    const now = Date.now();
    const existingSessionIds: string[] = [];

    for (let index = 0; index < maxActive; index += 1) {
      const refreshSecret = randomBytes(32).toString('base64url');
      const refreshHash = pepper.hash(HashPurpose.REFRESH_TOKEN, refreshSecret);
      const session = await app.get(SessionsService).createSession(
        {
          userId: user.id,
          refreshTokenHash: refreshHash.hash,
          refreshTokenLocator: randomBytes(16).toString('base64url'),
          pepperVersion: refreshHash.version,
          expiresAt: new Date(now + 7 * 86400_000),
          absoluteExpiresAt: new Date(now + 30 * 86400_000),
          deviceInfo: {
            userAgent: `concurrent-limit-session-${index}`,
            ipAddress: '127.0.0.1',
            browser: 'test',
            operatingSystem: 'test',
            deviceType: DeviceTypeEnum.DESKTOP,
          },
        },
        dataSource.manager,
      );
      existingSessionIds.push(session.id);
      sessionIds.push(session.id);
      await dataSource
        .getRepository(UserSessionEntity)
        .update(
          { id: session.id },
          { createdAt: new Date(now - (maxActive - index) * 1000) },
        );
      const accessToken = await jwt.issueAccessToken({
        userId: user.id,
        sessionId: session.id,
        role: user.role,
      });
      await authState.setActiveJtiUnlessRevoked(
        session.id,
        accessToken.jti,
        600,
      );
    }

    const login = (userAgent: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', userAgent)
        .set('X-Forwarded-For', '198.51.100.26')
        .send({ email, password });
    const [first, second] = await Promise.all([
      login('login-limit-race-one'),
      login('login-limit-race-two'),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const claims = await Promise.all([
      jwt.verifyAccessToken(first.body.data.accessToken as string),
      jwt.verifyAccessToken(second.body.data.accessToken as string),
    ]);
    sessionIds.push(...claims.map(({ sid }) => sid));

    const oldest = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: existingSessionIds[0] });
    expect(oldest.revokedAt).toBeInstanceOf(Date);
    expect(oldest.revokeReason).toBe(SessionRevokeReason.MAX_SESSIONS_EXCEEDED);
    expect(oldest.revokedBy).toBe(user.id);
    expect((await authState.getSnapshot(oldest.id)).revoked).toBe(true);
    await expect(authState.getActiveJti(oldest.id)).resolves.toBeNull();

    const activeSessions = (
      await dataSource
        .getRepository(UserSessionEntity)
        .find({ where: { userId: user.id } })
    ).filter((session) => session.revokedAt === null);
    expect(activeSessions).toHaveLength(maxActive);
  });

  it('returns indistinguishable reset-request responses and enqueues a no-op for unknown emails', async () => {
    const registeredEmail = `reset-request-known-${randomUUID()}@example.test`;
    const unknownEmail = `reset-request-unknown-${randomUUID()}@example.test`;
    await seedLoginUser(registeredEmail, 'Reset-Request-Password-1!');

    const makeRequest = (email: string, ip: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/password-reset/request')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('X-Forwarded-For', ip)
        .send({ email });
    const [registered, unknown] = await Promise.all([
      makeRequest(registeredEmail, '198.51.100.70'),
      makeRequest(unknownEmail, '198.51.100.71'),
    ]);

    expect(registered.status).toBe(202);
    expect(unknown.status).toBe(202);
    const comparableBody = (body: Record<string, unknown>) => {
      const { requestId: _requestId, timestamp: _timestamp, ...stable } = body;
      return stable;
    };
    expect(comparableBody(registered.body)).toEqual(
      comparableBody(unknown.body),
    );

    const volatileHeaders = new Set([
      'date',
      'content-length',
      'x-request-id',
      'x-correlation-id',
    ]);
    const comparableHeaders = (response: Response) =>
      Object.fromEntries(
        Object.keys(response.headers)
          .filter((name) => !volatileHeaders.has(name))
          .sort()
          .map((name) => [name, response.headers[name]]),
      );
    expect(comparableHeaders(registered)).toEqual(comparableHeaders(unknown));

    expect(mailQueue.add).toHaveBeenCalledTimes(2);
    expect(mailQueue.add.mock.calls.map(([name]) => name)).toEqual([
      'send-password-reset',
      'send-password-reset',
    ]);
    const queuedPayloads = mailQueue.add.mock.calls.map(
      ([, payload]) => payload,
    );
    const sendPayload = queuedPayloads.find(
      (payload) =>
        typeof payload === 'object' &&
        payload !== null &&
        'type' in payload &&
        payload.type === 'send',
    );
    const noopPayload = queuedPayloads.find(
      (payload) =>
        typeof payload === 'object' &&
        payload !== null &&
        'type' in payload &&
        payload.type === 'noop',
    );
    expect(sendPayload).toMatchObject({
      type: 'send',
      email: registeredEmail,
    });
    expect(noopPayload).toEqual({ type: 'noop' });
    expect(JSON.stringify(noopPayload)).not.toContain(unknownEmail);
  });

  it('validates reset tokens without consuming them, then consumes once and revokes every session', async () => {
    const email = `reset-lifecycle-${randomUUID()}@example.test`;
    const oldPassword = 'Reset-Lifecycle-Password-1!';
    const newPassword = 'Reset-Lifecycle-Password-2!';
    const user = await seedLoginUser(email, oldPassword);
    const first = await loginAndCaptureSession(
      email,
      oldPassword,
      'reset-lifecycle-device-one',
      '198.51.100.72',
    );
    const second = await loginAndCaptureSession(
      email,
      oldPassword,
      'reset-lifecycle-device-two',
      '198.51.100.73',
    );
    const token = await requestPasswordReset(email, '198.51.100.74');
    const [locator, secret] = token.split('.');
    expect(locator).toBeTruthy();
    expect(secret).toBeTruthy();
    const dataSource = app.get(DataSource);
    const tokenRepository = dataSource.getRepository(PasswordResetTokenEntity);
    const tokenRow = await tokenRepository.findOneByOrFail({ id: locator });
    expect(tokenRow.tokenHash).toEqual(
      pepper.hash(HashPurpose.RESET_TOKEN, secret!).hash,
    );
    expect(tokenRow.tokenHash.toString()).not.toContain(token);

    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/validate')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .send({ token })
      .expect(200);
    expect(
      (await tokenRepository.findOneByOrFail({ id: locator })).usedAt,
    ).toBeNull();

    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/validate')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .send({ token: 'malformed-token' })
      .expect(401);

    const confirmation = {
      token,
      newPassword,
      confirmPassword: newPassword,
    };
    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/confirm')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .send(confirmation)
      .expect(200);

    const consumed = await tokenRepository.findOneByOrFail({ id: locator });
    expect(consumed.usedAt).toBeInstanceOf(Date);
    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/confirm')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .send(confirmation)
      .expect(401);

    const credential = await dataSource
      .getRepository(UserCredentialEntity)
      .findOneByOrFail({ userId: user.id });
    expect(
      await app
        .get(HashingService)
        .verify(newPassword, credential.passwordHash, credential.pepperVersion),
    ).toBe(true);

    for (const sessionId of [first.sid, second.sid]) {
      const session = await dataSource
        .getRepository(UserSessionEntity)
        .findOneByOrFail({ id: sessionId });
      expect(session.revokeReason).toBe(SessionRevokeReason.PASSWORD_RESET);
      expect(session.revokedBy).toBe(user.id);
      expect(session.revokedAt).toBeInstanceOf(Date);
      await expect(authState.getActiveJti(sessionId)).resolves.toBeNull();
      expect((await authState.getSnapshot(sessionId)).revoked).toBe(true);
    }

    await clearPasswordResetCooldown(email);
    const expiredToken = await requestPasswordReset(email, '198.51.100.75');
    const [expiredLocator] = expiredToken.split('.');
    const expiredCreatedAt = new Date(Date.now() - 10_000);
    await tokenRepository.update(
      { id: expiredLocator },
      {
        createdAt: expiredCreatedAt,
        expiresAt: new Date(expiredCreatedAt.getTime() + 1_000),
      },
    );
    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/confirm')
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .send({
        token: expiredToken,
        newPassword: 'Reset-Lifecycle-Password-3!',
        confirmPassword: 'Reset-Lifecycle-Password-3!',
      })
      .expect(401);
  });

  it('allows only one concurrent reset confirmation to consume a token', async () => {
    const email = `reset-concurrent-${randomUUID()}@example.test`;
    const user = await seedLoginUser(email, 'Reset-Concurrent-Password-1!');
    const token = await requestPasswordReset(email, '198.51.100.76');
    const [locator] = token.split('.');
    const candidates = [
      'Reset-Concurrent-Password-2!',
      'Reset-Concurrent-Password-3!',
    ];
    const responses = await Promise.all(
      candidates.map((newPassword) =>
        request(app.getHttpServer())
          .post('/api/v1/auth/password-reset/confirm')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .send({ token, newPassword, confirmPassword: newPassword }),
      ),
    );

    expect(
      responses.map(({ status }) => status).sort((left, right) => left - right),
    ).toEqual([200, 401]);
    const credential = await app
      .get(DataSource)
      .getRepository(UserCredentialEntity)
      .findOneByOrFail({ userId: user.id });
    const validCandidates = await Promise.all(
      candidates.map((password) =>
        app
          .get(HashingService)
          .verify(password, credential.passwordHash, credential.pepperVersion),
      ),
    );
    expect(validCandidates.filter(Boolean)).toHaveLength(1);
    expect(
      (
        await app
          .get(DataSource)
          .getRepository(PasswordResetTokenEntity)
          .findOneByOrFail({ id: locator! })
      ).usedAt,
    ).toBeInstanceOf(Date);
  });

  it('invalidates the prior unused reset token when issuing a replacement', async () => {
    const email = `reset-replacement-${randomUUID()}@example.test`;
    const user = await seedLoginUser(email, 'Reset-Replacement-Password-1!');
    const firstToken = await requestPasswordReset(email, '198.51.100.79');
    await clearPasswordResetCooldown(email);
    const secondToken = await requestPasswordReset(email, '198.51.100.80');
    const tokens = await app
      .get(DataSource)
      .getRepository(PasswordResetTokenEntity)
      .find({ where: { userId: user.id } });

    expect(tokens).toHaveLength(2);
    expect(tokens.filter(({ usedAt }) => usedAt === null)).toHaveLength(1);
    expect(tokens.find(({ usedAt }) => usedAt instanceof Date)).toBeDefined();
    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/validate')
      .send({ token: firstToken })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/validate')
      .send({ token: secondToken })
      .expect(200);
  });

  it('deduplicates concurrent reset-token issuance within the cooldown window for the same user', async () => {
    const email = `reset-request-race-${randomUUID()}@example.test`;
    const user = await seedLoginUser(email, 'Reset-Request-Race-Password-1!');
    const responses = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/auth/password-reset/request')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('X-Forwarded-For', '198.51.100.81')
        .send({ email }),
      request(app.getHttpServer())
        .post('/api/v1/auth/password-reset/request')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('X-Forwarded-For', '198.51.100.82')
        .send({ email }),
    ]);

    expect(responses.map(({ status }) => status)).toEqual([202, 202]);
    const tokens = await app
      .get(DataSource)
      .getRepository(PasswordResetTokenEntity)
      .find({ where: { userId: user.id } });
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.usedAt).toBeNull();
  });

  it('changes the password only after current-password verification and revokes other sessions', async () => {
    const email = `change-password-${randomUUID()}@example.test`;
    const oldPassword = 'Change-Password-Old-1!';
    const newPassword = 'Change-Password-New-2!';
    const user = await seedLoginUser(email, oldPassword);
    const current = await loginAndCaptureSession(
      email,
      oldPassword,
      'change-password-current-device',
      '198.51.100.77',
    );
    const other = await loginAndCaptureSession(
      email,
      oldPassword,
      'change-password-other-device',
      '198.51.100.78',
    );

    const route = (accessToken: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${accessToken}`);
    const invalid = await route(current.accessToken).send({
      currentPassword: 'Definitely-Wrong-Password-1!',
      newPassword,
      confirmPassword: newPassword,
    });
    expect(invalid.status).toBe(401);

    await request(app.getHttpServer())
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${current.accessToken}`)
      .send({
        currentPassword: oldPassword,
        newPassword,
        confirmPassword: newPassword,
      })
      .expect(200);

    const credential = await app
      .get(DataSource)
      .getRepository(UserCredentialEntity)
      .findOneByOrFail({ userId: user.id });
    expect(
      await app
        .get(HashingService)
        .verify(newPassword, credential.passwordHash, credential.pepperVersion),
    ).toBe(true);
    const currentSession = await app
      .get(DataSource)
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: current.sid });
    const otherSession = await app
      .get(DataSource)
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: other.sid });
    expect(currentSession.revokedAt).toBeNull();
    expect(otherSession.revokeReason).toBe(SessionRevokeReason.PASSWORD_CHANGE);
    expect(otherSession.revokedBy).toBe(user.id);
    expect(otherSession.revokedAt).toBeInstanceOf(Date);
    expect(await authState.getActiveJti(current.sid)).toBe(current.jti);
    await expect(authState.getActiveJti(other.sid)).resolves.toBeNull();
  });

  it('throttles reset requests by normalized email across different IPs', async () => {
    const email = `reset-throttle-${randomUUID()}@example.test`;
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        request(app.getHttpServer())
          .post('/api/v1/auth/password-reset/request')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('X-Forwarded-For', `198.51.100.${80 + index}`)
          .send({ email }),
      ),
    );

    expect(
      responses.map(({ status }) => status).sort((left, right) => left - right),
    ).toEqual([202, 202, 202, 202, 202, 429]);
    expect(mailQueue.add).toHaveBeenCalledTimes(5);
  });

  it('throttles password changes by authenticated user before password verification', async () => {
    const email = `change-password-throttle-${randomUUID()}@example.test`;
    const password = 'Change-Password-Throttle-1!';
    await seedLoginUser(email, password);
    const login = await loginAndCaptureSession(
      email,
      password,
      'change-password-throttle-device',
      '198.51.100.90',
    );
    const verifyPassword = vi.spyOn(app.get(HashingService), 'verify');

    try {
      const responses = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          request(app.getHttpServer())
            .post('/api/v1/auth/change-password')
            .set('Authorization', `Bearer ${login.accessToken}`)
            .set('X-Forwarded-For', `198.51.100.${91 + index}`)
            .send({
              currentPassword: 'Wrong-Password-For-Throttle-1!',
              newPassword: 'Change-Password-Throttle-2!',
              confirmPassword: 'Change-Password-Throttle-2!',
            }),
        ),
      );

      expect(
        responses
          .map(({ status }) => status)
          .sort((left, right) => left - right),
      ).toEqual([401, 401, 401, 401, 401, 429]);
      expect(verifyPassword).toHaveBeenCalledTimes(5);
    } finally {
      verifyPassword.mockRestore();
    }
  });

  it('returns 503 and invalidates a reset token when mail enqueueing fails', async () => {
    const email = `reset-mail-failure-${randomUUID()}@example.test`;
    const user = await seedLoginUser(email, 'Reset-Mail-Failure-Password-1!');
    const enqueue = vi
      .spyOn(app.get(MailProducer), 'enqueuePasswordResetEmail')
      .mockRejectedValue(new Error('reset-secret-must-not-be-logged'));

    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/password-reset/request')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('X-Forwarded-For', '198.51.100.97')
        .send({ email })
        .expect(503);
    } finally {
      enqueue.mockRestore();
    }

    const resetTokens = await app
      .get(DataSource)
      .getRepository(PasswordResetTokenEntity)
      .find({ where: { userId: user.id } });
    expect(resetTokens).toHaveLength(1);
    expect(resetTokens[0]?.usedAt).toBeInstanceOf(Date);
  });

  it('lists active user sessions safely and clears refresh cookie only on current-session delete', async () => {
    const email = `sessions-list-${randomUUID()}@example.test`;
    const otherEmail = `sessions-other-${randomUUID()}@example.test`;
    const password = 'Sessions-List-Password-1!';
    await seedLoginUser(email, password);
    await seedLoginUser(otherEmail, password);

    const first = await loginAndCaptureSession(
      email,
      password,
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      '203.0.113.10',
    );
    const second = await loginAndCaptureSession(
      email,
      password,
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
      '203.0.113.11',
    );
    const foreign = await loginAndCaptureSession(
      otherEmail,
      password,
      'Mozilla/5.0 (X11; Linux x86_64) Firefox/120.0',
      '203.0.113.12',
    );

    const listRes = await request(app.getHttpServer())
      .get('/api/v1/sessions')
      .set('Authorization', `Bearer ${second.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.11')
      .expect(200);

    expect(listRes.headers['cache-control']).toBe('no-store');
    expect(listRes.body.data).toHaveLength(2);
    const listedIds = (listRes.body.data as Array<{ id: string }>).map(
      ({ id }) => id,
    );
    expect(listedIds).toContain(first.sid);
    expect(listedIds).toContain(second.sid);
    expect(listedIds).not.toContain(foreign.sid);

    const currentEntry = (
      listRes.body.data as Array<Record<string, unknown>>
    ).find((entry) => entry.id === second.sid);
    expect(currentEntry).toMatchObject({
      id: second.sid,
      isCurrent: true,
      ipAddress: '203.0.113.0/24',
      deviceInfo: {
        browser: expect.stringContaining('Safari'),
        operatingSystem: expect.any(String),
        deviceType: DeviceTypeEnum.DESKTOP,
      },
    });
    expect(JSON.stringify(listRes.body.data)).not.toContain('Mozilla');
    expect(JSON.stringify(listRes.body.data)).not.toContain('refreshToken');
    expect(JSON.stringify(listRes.body.data)).not.toContain('203.0.113.11');

    // Foreign session delete is an indistinguishable 204 no-op
    const foreignDelete = await request(app.getHttpServer())
      .delete(`/api/v1/sessions/${foreign.sid}`)
      .set('Authorization', `Bearer ${second.accessToken}`)
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .expect(204);
    expect(foreignDelete.headers['set-cookie']).toBeUndefined();
    expect(
      (
        await app
          .get(DataSource)
          .getRepository(UserSessionEntity)
          .findOneByOrFail({ id: foreign.sid })
      ).revokedAt,
    ).toBeNull();

    // Non-UUID session ID returns 400 rather than a 500 PostgreSQL error
    await request(app.getHttpServer())
      .delete('/api/v1/sessions/not-a-uuid')
      .set('Authorization', `Bearer ${second.accessToken}`)
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .expect(400);

    // Deleting another owned session does not clear the current cookie
    const otherDelete = await request(app.getHttpServer())
      .delete(`/api/v1/sessions/${first.sid}`)
      .set('Authorization', `Bearer ${second.accessToken}`)
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .expect(204);
    expect(otherDelete.headers['set-cookie']).toBeUndefined();

    // Deleting the current session clears the refresh cookie and fences Redis
    const currentDelete = await request(app.getHttpServer())
      .delete(`/api/v1/sessions/${second.sid}`)
      .set('Authorization', `Bearer ${second.accessToken}`)
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .expect(204);
    const cookieName = config.getOrThrow<string>('COOKIE_NAME');
    expect(String(currentDelete.headers['set-cookie']?.[0])).toContain(
      `${cookieName}=;`,
    );
    await expect(authState.getActiveJti(second.sid)).resolves.toBeNull();
  });

  it('reads, updates, and soft-deletes the authenticated user profile atomically', async () => {
    const email = `profile-user-${randomUUID()}@example.test`;
    const password = 'Profile-Password-1!';
    const user = await seedLoginUser(email, password);
    const sessionA = await loginAndCaptureSession(
      email,
      password,
      'profile-device-a',
      '203.0.113.20',
    );
    const sessionB = await loginAndCaptureSession(
      email,
      password,
      'profile-device-b',
      '203.0.113.21',
    );

    const profileRes = await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${sessionA.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.20')
      .expect(200);
    expect(profileRes.headers['cache-control']).toBe('no-store');
    expect(Object.keys(profileRes.body.data).sort()).toEqual([
      'createdAt',
      'displayName',
      'email',
      'hasPassword',
      'id',
      'locale',
      'role',
      'status',
      'twoFactorEnabled',
    ]);
    expect(profileRes.body.data.hasPassword).toBe(true);

    // Rejects non-whitelisted fields like role or email
    await request(app.getHttpServer())
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${sessionA.accessToken}`)
      .send({ role: 'admin' })
      .expect(400);

    const updatedRes = await request(app.getHttpServer())
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${sessionA.accessToken}`)
      .send({ displayName: 'Profile Updated', locale: 'ar' })
      .expect(200);
    expect(updatedRes.body.data).toMatchObject({
      id: user.id,
      displayName: 'Profile Updated',
      locale: 'ar',
    });

    // Wrong password on DELETE /users/me leaves user active
    await request(app.getHttpServer())
      .delete('/api/v1/users/me')
      .set('Authorization', `Bearer ${sessionA.accessToken}`)
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .send({ password: 'Wrong-Password-1!' })
      .expect(401);

    const deleteRes = await request(app.getHttpServer())
      .delete('/api/v1/users/me')
      .set('Authorization', `Bearer ${sessionA.accessToken}`)
      .set('Origin', config.getOrThrow<string>('APP_URL'))
      .send({ password })
      .expect(200);
    expect(deleteRes.body).toMatchObject({
      success: true,
      statusCode: 200,
      message: 'Account deleted successfully.',
    });
    const cookieName = config.getOrThrow<string>('COOKIE_NAME');
    expect(String(deleteRes.headers['set-cookie']?.[0])).toContain(
      `${cookieName}=;`,
    );

    const deletedUser = await app
      .get(DataSource)
      .getRepository(UserEntity)
      .findOneByOrFail({ id: user.id });
    expect(deletedUser.status).toBe(UserStatus.DELETED);
    expect(deletedUser.deletedAt).toBeInstanceOf(Date);

    for (const sid of [sessionA.sid, sessionB.sid]) {
      const revoked = await app
        .get(DataSource)
        .getRepository(UserSessionEntity)
        .findOneByOrFail({ id: sid });
      expect(revoked.revokeReason).toBe(SessionRevokeReason.ACCOUNT_DELETED);
      await expect(authState.getActiveJti(sid)).resolves.toBeNull();
    }
  });

  it('completes email change, preserves current session, fences other sessions, and notifies both addresses', async () => {
    const oldEmail = `email-change-old-${randomUUID()}@example.test`;
    const newEmail = `email-change-new-${randomUUID()}@example.test`;
    createdEmails.push(newEmail);
    const password = 'Email-Change-Password-1!';
    const user = await seedLoginUser(oldEmail, password);
    const current = await loginAndCaptureSession(
      oldEmail,
      password,
      'email-change-current',
      '203.0.113.30',
    );
    const other = await loginAndCaptureSession(
      oldEmail,
      password,
      'email-change-other',
      '203.0.113.31',
    );

    const enqueueOtp = vi
      .spyOn(app.get(MailProducer), 'enqueueOtpEmail')
      .mockResolvedValue(undefined);
    let otpCode = '';
    try {
      await request(app.getHttpServer())
        .post('/api/v1/users/me/email-change/request')
        .set('Authorization', `Bearer ${current.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.30')
        .send({ email: newEmail, password })
        .expect(202);
      expect(enqueueOtp).toHaveBeenCalledWith(
        expect.objectContaining({
          email: newEmail,
          type: OTPTypeEnum.UPDATE_EMAIL,
        }),
      );
      otpCode = enqueueOtp.mock.calls[0][0].OTP;
    } finally {
      enqueueOtp.mockRestore();
    }

    // Current email remains unchanged until confirm
    expect(
      (
        await app
          .get(DataSource)
          .getRepository(UserEntity)
          .findOneByOrFail({ id: user.id })
      ).email,
    ).toBe(oldEmail);

    mailQueue.add.mockClear();
    const confirmRes = await request(app.getHttpServer())
      .post('/api/v1/users/me/email-change/confirm')
      .set('Authorization', `Bearer ${current.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.30')
      .send({ code: otpCode })
      .expect(200);
    expect(confirmRes.body.data).toEqual({ email: newEmail });

    const updatedUser = await app
      .get(DataSource)
      .getRepository(UserEntity)
      .findOneByOrFail({ id: user.id });
    expect(updatedUser.email).toBe(newEmail);

    const currentSession = await app
      .get(DataSource)
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: current.sid });
    const otherSession = await app
      .get(DataSource)
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: other.sid });
    expect(currentSession.revokedAt).toBeNull();
    expect(otherSession.revokeReason).toBe(SessionRevokeReason.EMAIL_CHANGED);
    await expect(authState.getActiveJti(current.sid)).resolves.toBe(current.jti);
    await expect(authState.getActiveJti(other.sid)).resolves.toBeNull();

    const noticeCalls = mailQueue.add.mock.calls.filter(
      ([jobName]) => jobName === 'send-email-changed-notice',
    );
    expect(noticeCalls).toHaveLength(2);
  });

  it('handles email-change resend and maps users_email_uq conflict on confirm without revoking sessions', async () => {
    const email = `email-race-owner-${randomUUID()}@example.test`;
    const targetEmail = `email-race-target-${randomUUID()}@example.test`;
    const password = 'Email-Race-Password-1!';
    const owner = await seedLoginUser(email, password);
    const session = await loginAndCaptureSession(
      email,
      password,
      'email-race-device',
      '203.0.113.60',
    );

    const enqueueOtp = vi
      .spyOn(app.get(MailProducer), 'enqueueOtpEmail')
      .mockResolvedValue(undefined);
    let resentCode = '';
    try {
      await request(app.getHttpServer())
        .post('/api/v1/users/me/email-change/request')
        .set('Authorization', `Bearer ${session.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.60')
        .send({ email: targetEmail, password })
        .expect(202);

      // Bypass resend cooldown in Redis so resend can execute deterministically
      const resendKeys = await app
        .get<Redis>(REDIS_CLIENT)
        .keys(`otp:*:cooldown`);
      if (resendKeys.length > 0) {
        await app.get<Redis>(REDIS_CLIENT).del(...resendKeys);
      }

      await request(app.getHttpServer())
        .post('/api/v1/users/me/email-change/resend')
        .set('Authorization', `Bearer ${session.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.60')
        .expect(202);
      resentCode = enqueueOtp.mock.calls.at(-1)?.[0].OTP ?? '';
    } finally {
      enqueueOtp.mockRestore();
    }

    // Wrong OTP does not consume pending state; subsequent collision still hits confirm
    await request(app.getHttpServer())
      .post('/api/v1/users/me/email-change/confirm')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.60')
      .send({ code: '000000' })
      .expect(400);

    // Another user claims targetEmail before confirmation commits
    await seedLoginUser(targetEmail, password);

    const conflict = await request(app.getHttpServer())
      .post('/api/v1/users/me/email-change/confirm')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.60')
      .send({ code: resentCode })
      .expect(409);
    expect(conflict.body.errorCode).toBe(ErrorCode.AUTH_EMAIL_ALREADY_EXISTS);

    expect(
      (
        await app
          .get(DataSource)
          .getRepository(UserEntity)
          .findOneByOrFail({ id: owner.id })
      ).email,
    ).toBe(email);
    await expect(authState.getActiveJti(session.sid)).resolves.toBe(
      session.jti,
    );
  });

  it('enables TOTP 2FA, enforces same-step replay rules, manages recovery codes, revokes other sessions on disable, and cleans up on soft delete', async () => {
    const fixedMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedMs);
    try {
      const email = `2fa-settings-${randomUUID()}@example.test`;
      const password = 'TwoFactor-Settings-1!';
      const user = await seedLoginUser(email, password);
      const sessionA = await loginAndCaptureSession(
        email,
        password,
        '2fa-settings-device-a',
        '203.0.113.40',
      );
      const sessionB = await loginAndCaptureSession(
        email,
        password,
        '2fa-settings-device-b',
        '203.0.113.41',
      );

      // Confirm before setup returns 400 TWO_FACTOR_SETUP_EXPIRED; disable returns 409 TWO_FACTOR_NOT_ENABLED
      const expiredRes = await request(app.getHttpServer())
        .patch('/api/v1/users/me/2fa/enable/confirm')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.40')
        .send({ code: '123456' })
        .expect(400);
      expect(expiredRes.body.errorCode).toBe(ErrorCode.TWO_FACTOR_SETUP_EXPIRED);

      const notEnabledRes = await request(app.getHttpServer())
        .patch('/api/v1/users/me/2fa/disable')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.40')
        .send({ password, code: '123456' })
        .expect(409);
      expect(notEnabledRes.body.errorCode).toBe(
        ErrorCode.TWO_FACTOR_NOT_ENABLED,
      );

      // Initiate enrollment: flag stays false until confirm
      const setupRes = await request(app.getHttpServer())
        .post('/api/v1/users/me/2fa/enable/request')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.40')
        .send({ password })
        .expect(200);
      expect(setupRes.body.data).toMatchObject({
        secret: expect.stringMatching(/^[A-Z2-7]{32}$/),
        otpauthUri: expect.stringContaining('otpauth://totp/'),
        qrCodeDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
        expiresAt: expect.any(String),
      });
      const secret = setupRes.body.data.secret as string;
      expect(
        (
          await app
            .get(DataSource)
            .getRepository(UserEntity)
            .findOneByOrFail({ id: user.id })
        ).twoFactorEnabled,
      ).toBe(false);

      // Invalid confirm releases pending claim so retrying with valid code succeeds
      await request(app.getHttpServer())
        .patch('/api/v1/users/me/2fa/enable/confirm')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.40')
        .send({ code: '000000' })
        .expect(400);

      const confirmCode = generateTotpCode(secret, 0);
      const enableConfirmRes = await request(app.getHttpServer())
        .patch('/api/v1/users/me/2fa/enable/confirm')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.40')
        .send({ code: confirmCode })
        .expect(200);
      expect(enableConfirmRes.body).toMatchObject({
        success: true,
        statusCode: 200,
        message: 'Two-factor authentication enabled successfully.',
        data: { recoveryCodes: expect.any(Array) },
      });
      expect(enableConfirmRes.body.data.recoveryCodes).toHaveLength(10);
      expect(mailQueue.add).toHaveBeenCalledWith(
        'send-two-factor-notice',
        expect.objectContaining({ email, variant: 'enabled' }),
        expect.any(Object),
      );

      // Second enable request returns 409 TWO_FACTOR_ALREADY_ENABLED
      const alreadyEnabledRes = await request(app.getHttpServer())
        .post('/api/v1/users/me/2fa/enable/request')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.40')
        .send({ password })
        .expect(409);
      expect(alreadyEnabledRes.body.errorCode).toBe(
        ErrorCode.TWO_FACTOR_ALREADY_ENABLED,
      );

      // Login using the exact same enrollment step code fails (same-step replay) without incrementing failure lock,
      // while the next step (+1) succeeds!
      const challengeLogin = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', '2fa-verify-device')
        .set('X-Forwarded-For', '203.0.113.42')
        .send({ email, password })
        .expect(200);
      const challengeId = challengeLogin.body.data.challengeId as string;

      await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', '2fa-verify-device')
        .set('X-Forwarded-For', '203.0.113.42')
        .send({ challengeId, code: confirmCode })
        .expect(400);

      const nextStepRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', '2fa-verify-device')
        .set('X-Forwarded-For', '203.0.113.42')
        .send({ challengeId, code: generateTotpCode(secret, 1) })
        .expect(200);
      sessionIds.push(
        (
          await jwt.verifyAccessToken(
            nextStepRes.body.data.accessToken as string,
          )
        ).sid,
      );

      // Password reset leaves twoFactorEnabled and TOTP credentials untouched
      const resetToken = await requestPasswordReset(email, '203.0.113.43');
      await request(app.getHttpServer())
        .post('/api/v1/auth/password-reset/confirm')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('X-Forwarded-For', '203.0.113.43')
        .send({
          token: resetToken,
          newPassword: 'TwoFactor-Settings-2!',
          confirmPassword: 'TwoFactor-Settings-2!',
        })
        .expect(200);
      expect(
        (
          await app
            .get(DataSource)
            .getRepository(UserEntity)
            .findOneByOrFail({ id: user.id })
        ).twoFactorEnabled,
      ).toBe(true);
      expect(
        (
          await app
            .get(DataSource)
            .getRepository(UserSessionEntity)
            .findOneByOrFail({ id: sessionB.sid })
        ).revokeReason,
      ).toBe(SessionRevokeReason.PASSWORD_RESET);

      // Re-login after password reset using session from step+1 -> regenerate + status + disable
      const sessionC = await loginAndCaptureSessionWithTotp(
        email,
        'TwoFactor-Settings-2!',
        secret,
        '203.0.113.44',
      );
      async function loginAndCaptureSessionWithTotp(
        e: string,
        p: string,
        s: string,
        ip: string,
      ) {
        nowSpy.mockReturnValue(fixedMs + 60_000);
        const start = await request(app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', '2fa-settings-device-c')
          .set('X-Forwarded-For', ip)
          .send({ email: e, password: p })
          .expect(200);
        const verified = await request(app.getHttpServer())
          .post('/api/v1/auth/login/verify')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', '2fa-settings-device-c')
          .set('X-Forwarded-For', ip)
          .send({
            challengeId: start.body.data.challengeId,
            code: generateTotpCode(s, 0),
          })
          .expect(200);
        const c = await jwt.verifyAccessToken(
          verified.body.data.accessToken as string,
        );
        sessionIds.push(c.sid);
        return { ...c, accessToken: verified.body.data.accessToken as string };
      }

      const statusRes = await request(app.getHttpServer())
        .get('/api/v1/users/me/2fa/recovery-codes/status')
        .set('Authorization', `Bearer ${sessionC.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.44')
        .expect(200);
      expect(statusRes.body.data).toEqual({ remainingCount: 10 });

      nowSpy.mockReturnValue(fixedMs + 90_000);
      const regenRes = await request(app.getHttpServer())
        .post('/api/v1/users/me/2fa/recovery-codes/regenerate')
        .set('Authorization', `Bearer ${sessionC.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.44')
        .send({
          password: 'TwoFactor-Settings-2!',
          code: generateTotpCode(secret, 0),
        })
        .expect(200);
      expect(regenRes.body.data.recoveryCodes).toHaveLength(10);

      // Open a second active session (sessionD) after password reset so disable revokes it with TWO_FACTOR_DISABLED
      nowSpy.mockReturnValue(fixedMs + 120_000);
      const dStart = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', '2fa-settings-device-d')
        .set('X-Forwarded-For', '203.0.113.45')
        .send({ email, password: 'TwoFactor-Settings-2!' })
        .expect(200);
      const dVerified = await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', '2fa-settings-device-d')
        .set('X-Forwarded-For', '203.0.113.45')
        .send({
          challengeId: dStart.body.data.challengeId,
          code: generateTotpCode(secret, 0),
        })
        .expect(200);
      const sessionD = await jwt.verifyAccessToken(
        dVerified.body.data.accessToken as string,
      );
      sessionIds.push(sessionD.sid);

      // Disable using one of the regenerated recovery codes: revokes other sessions (TWO_FACTOR_DISABLED), keeps current
      const disableRes = await request(app.getHttpServer())
        .patch('/api/v1/users/me/2fa/disable')
        .set('Authorization', `Bearer ${sessionC.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.44')
        .send({
          password: 'TwoFactor-Settings-2!',
          recoveryCode: regenRes.body.data.recoveryCodes[0],
        })
        .expect(200);
      expect(disableRes.body.message).toBe(
        'Two-factor authentication disabled successfully.',
      );

      expect(
        (
          await app
            .get(DataSource)
            .getRepository(UserEntity)
            .findOneByOrFail({ id: user.id })
        ).twoFactorEnabled,
      ).toBe(false);
      await expect(
        app
          .get(DataSource)
          .getRepository(UserTotpCredentialEntity)
          .count({ where: { userId: user.id } }),
      ).resolves.toBe(0);
      await expect(
        app
          .get(DataSource)
          .getRepository(UserRecoveryCodeEntity)
          .count({ where: { userId: user.id } }),
      ).resolves.toBe(0);

      const sessionDRow = await app
        .get(DataSource)
        .getRepository(UserSessionEntity)
        .findOneByOrFail({ id: sessionD.sid });
      expect(sessionDRow.revokeReason).toBe(
        SessionRevokeReason.TWO_FACTOR_DISABLED,
      );
      await expect(authState.getActiveJti(sessionC.sid)).resolves.toBe(
        sessionC.jti,
      );

      // Soft delete cleanup: enroll TOTP on a second user and verify DELETE /users/me deletes credentials & codes
      const delData = await seedTotpTwoFactorUser();
      const delStart = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'soft-delete-device')
        .set('X-Forwarded-For', '203.0.113.46')
        .send({ email: delData.email, password: delData.password })
        .expect(200);
      const delLogin = await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'soft-delete-device')
        .set('X-Forwarded-For', '203.0.113.46')
        .send({
          challengeId: delStart.body.data.challengeId,
          code: generateTotpCode(delData.secret, 0),
        })
        .expect(200);

      await request(app.getHttpServer())
        .delete('/api/v1/users/me')
        .set('Authorization', `Bearer ${delLogin.body.data.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.46')
        .send({ password: delData.password })
        .expect(400);

      nowSpy.mockReturnValue(fixedMs + 150_000);
      await request(app.getHttpServer())
        .delete('/api/v1/users/me')
        .set('Authorization', `Bearer ${delLogin.body.data.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.46')
        .send({
          password: delData.password,
          code: generateTotpCode(delData.secret, 0),
        })
        .expect(200);

      expect(
        (
          await app
            .get(DataSource)
            .getRepository(UserEntity)
            .findOneByOrFail({ id: delData.user.id })
        ).twoFactorEnabled,
      ).toBe(false);
      await expect(
        app
          .get(DataSource)
          .getRepository(UserTotpCredentialEntity)
          .count({ where: { userId: delData.user.id } }),
      ).resolves.toBe(0);
      await expect(
        app
          .get(DataSource)
          .getRepository(UserRecoveryCodeEntity)
          .count({ where: { userId: delData.user.id } }),
      ).resolves.toBe(0);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('throttles sensitive user mutations by authenticated userId across different IPs', async () => {
    const email = `sensitive-throttle-${randomUUID()}@example.test`;
    const password = 'Sensitive-Throttle-1!';
    await seedLoginUser(email, password);
    const session = await loginAndCaptureSession(
      email,
      password,
      'sensitive-throttle-device',
      '203.0.113.50',
    );

    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        request(app.getHttpServer())
          .post('/api/v1/users/me/2fa/enable/request')
          .set('Authorization', `Bearer ${session.accessToken}`)
          .set('X-Forwarded-For', `203.0.113.${51 + index}`)
          .send({ password: 'Wrong-Password-1!' }),
      ),
    );

    expect(
      responses.map(({ status }) => status).sort((left, right) => left - right),
    ).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('enforces TOTP/recovery step-up and shared lockout on POST /users/me/email-change/request', async () => {
    const fixedMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedMs);

    const loginSeededTotp = async (
      seeded: Awaited<ReturnType<typeof seedTotpTwoFactorUser>>,
      userAgent: string,
      ip: string,
    ) => {
      const start = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', userAgent)
        .set('X-Forwarded-For', ip)
        .send({ email: seeded.email, password: seeded.password })
        .expect(200);
      const verified = await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', userAgent)
        .set('X-Forwarded-For', ip)
        .send({
          challengeId: start.body.data.challengeId,
          code: generateTotpCode(seeded.secret, 0),
        })
        .expect(200);
      const claims = await jwt.verifyAccessToken(
        verified.body.data.accessToken as string,
      );
      sessionIds.push(claims.sid);
      return {
        ...claims,
        accessToken: verified.body.data.accessToken as string,
      };
    };

    try {
      // User A: missing code (400), both codes (400), wrong TOTP (400 OTP_INVALID), valid TOTP (202)
      const userA = await seedTotpTwoFactorUser();
      const sessionA = await loginSeededTotp(
        userA,
        'stepup-email-a',
        '203.0.113.60',
      );
      const nextEmailA = `stepup-next-a-${randomUUID()}@example.test`;
      createdEmails.push(nextEmailA);

      nowSpy.mockReturnValue(fixedMs + 30_000);
      await request(app.getHttpServer())
        .post('/api/v1/users/me/email-change/request')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.60')
        .send({ email: nextEmailA, password: userA.password })
        .expect(400);

      await request(app.getHttpServer())
        .post('/api/v1/users/me/email-change/request')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.60')
        .send({
          email: nextEmailA,
          password: userA.password,
          code: generateTotpCode(userA.secret, 0),
          recoveryCode: userA.recoveryCodes[0],
        })
        .expect(400);

      const invalidCodeRes = await request(app.getHttpServer())
        .post('/api/v1/users/me/email-change/request')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.60')
        .send({
          email: nextEmailA,
          password: userA.password,
          code: '000000',
        })
        .expect(400);
      expect(invalidCodeRes.body.errorCode).toBe(ErrorCode.OTP_INVALID);

      await request(app.getHttpServer())
        .post('/api/v1/users/me/email-change/request')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.60')
        .send({
          email: nextEmailA,
          password: userA.password,
          code: generateTotpCode(userA.secret, 0),
        })
        .expect(202);

      // User B: valid recovery code (202) and single-use consumption
      const userB = await seedTotpTwoFactorUser();
      nowSpy.mockReturnValue(fixedMs);
      const sessionB = await loginSeededTotp(
        userB,
        'stepup-email-b',
        '203.0.113.61',
      );
      const nextEmailB = `stepup-next-b-${randomUUID()}@example.test`;
      createdEmails.push(nextEmailB);

      await request(app.getHttpServer())
        .post('/api/v1/users/me/email-change/request')
        .set('Authorization', `Bearer ${sessionB.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.61')
        .send({
          email: nextEmailB,
          password: userB.password,
          recoveryCode: userB.recoveryCodes[0],
        })
        .expect(202);

      const unusedCountB = await app
        .get(DataSource)
        .getRepository(UserRecoveryCodeEntity)
        .count({ where: { userId: userB.user.id, usedAt: IsNull() } });
      expect(unusedCountB).toBe(9);

      // User C: 4 failed TOTP attempts on login/verify + 5th via email-change/request locks TOTP (429)
      const userC = await seedTotpTwoFactorUser();
      const sessionC = await loginSeededTotp(
        userC,
        'stepup-email-c',
        '203.0.113.62',
      );
      const challengeC = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'stepup-email-c-lock')
        .set('X-Forwarded-For', '203.0.113.63')
        .send({ email: userC.email, password: userC.password })
        .expect(200);
      for (let i = 0; i < 4; i++) {
        await request(app.getHttpServer())
          .post('/api/v1/auth/login/verify')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', 'stepup-email-c-lock')
          .set('X-Forwarded-For', `203.0.113.${64 + i}`)
          .send({
            challengeId: challengeC.body.data.challengeId,
            code: '000000',
          })
          .expect(400);
      }
      await request(app.getHttpServer())
        .post('/api/v1/users/me/email-change/request')
        .set('Authorization', `Bearer ${sessionC.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.68')
        .send({
          email: `stepup-next-c-${randomUUID()}@example.test`,
          password: userC.password,
          code: '000000',
        })
        .expect(429);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('enforces TOTP/recovery step-up and shared lockout on change-password and DELETE /users/me', async () => {
    const fixedMs = Math.floor(Date.now() / 30_000) * 30_000 + 5_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedMs);

    const loginSeededTotp = async (
      seeded: Awaited<ReturnType<typeof seedTotpTwoFactorUser>>,
      userAgent: string,
      ip: string,
    ) => {
      const start = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', userAgent)
        .set('X-Forwarded-For', ip)
        .send({ email: seeded.email, password: seeded.password })
        .expect(200);
      const verified = await request(app.getHttpServer())
        .post('/api/v1/auth/login/verify')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', userAgent)
        .set('X-Forwarded-For', ip)
        .send({
          challengeId: start.body.data.challengeId,
          code: generateTotpCode(seeded.secret, 0),
        })
        .expect(200);
      const claims = await jwt.verifyAccessToken(
        verified.body.data.accessToken as string,
      );
      sessionIds.push(claims.sid);
      return {
        ...claims,
        accessToken: verified.body.data.accessToken as string,
      };
    };

    try {
      // User D: change-password missing (400), both (400), wrong TOTP (400), valid TOTP (200)
      const userD = await seedTotpTwoFactorUser();
      const sessionD = await loginSeededTotp(
        userD,
        'stepup-pwd-d',
        '203.0.113.70',
      );
      const nextPwdD = 'StepUp-Changed-D-2!';

      nowSpy.mockReturnValue(fixedMs + 30_000);
      await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${sessionD.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.70')
        .send({
          currentPassword: userD.password,
          newPassword: nextPwdD,
          confirmPassword: nextPwdD,
        })
        .expect(400);

      await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${sessionD.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.70')
        .send({
          currentPassword: userD.password,
          newPassword: nextPwdD,
          confirmPassword: nextPwdD,
          code: generateTotpCode(userD.secret, 0),
          recoveryCode: userD.recoveryCodes[0],
        })
        .expect(400);

      const badPwdCode = await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${sessionD.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.70')
        .send({
          currentPassword: userD.password,
          newPassword: nextPwdD,
          confirmPassword: nextPwdD,
          code: '000000',
        })
        .expect(400);
      expect(badPwdCode.body.errorCode).toBe(ErrorCode.OTP_INVALID);

      await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${sessionD.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.70')
        .send({
          currentPassword: userD.password,
          newPassword: nextPwdD,
          confirmPassword: nextPwdD,
          code: generateTotpCode(userD.secret, 0),
        })
        .expect(200);

      // User E: shared TOTP lockout blocks TOTP step-up on change-password (429), recovery code succeeds (200)
      const userE = await seedTotpTwoFactorUser();
      nowSpy.mockReturnValue(fixedMs);
      const sessionE = await loginSeededTotp(
        userE,
        'stepup-pwd-e',
        '203.0.113.71',
      );
      const challengeE = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'stepup-pwd-e-lock')
        .set('X-Forwarded-For', '203.0.113.72')
        .send({ email: userE.email, password: userE.password })
        .expect(200);
      for (let i = 0; i < 4; i++) {
        await request(app.getHttpServer())
          .post('/api/v1/auth/login/verify')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', 'stepup-pwd-e-lock')
          .set('X-Forwarded-For', `203.0.113.${73 + i}`)
          .send({
            challengeId: challengeE.body.data.challengeId,
            code: '000000',
          })
          .expect(400);
      }
      await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${sessionE.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.77')
        .send({
          currentPassword: userE.password,
          newPassword: 'StepUp-Changed-E-2!',
          confirmPassword: 'StepUp-Changed-E-2!',
          code: '000000',
        })
        .expect(429);

      await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${sessionE.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.78')
        .send({
          currentPassword: userE.password,
          newPassword: 'StepUp-Changed-E-2!',
          confirmPassword: 'StepUp-Changed-E-2!',
          recoveryCode: userE.recoveryCodes[0],
        })
        .expect(200);

      // User F: DELETE /users/me with both (400), invalid code (400), TOTP lockout (429), valid recovery code (200)
      const userF = await seedTotpTwoFactorUser();
      nowSpy.mockReturnValue(fixedMs);
      const sessionF = await loginSeededTotp(
        userF,
        'stepup-del-f',
        '203.0.113.80',
      );
      await request(app.getHttpServer())
        .delete('/api/v1/users/me')
        .set('Authorization', `Bearer ${sessionF.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.80')
        .send({
          password: userF.password,
          code: generateTotpCode(userF.secret, 0),
          recoveryCode: userF.recoveryCodes[0],
        })
        .expect(400);

      const challengeF = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', config.getOrThrow<string>('APP_URL'))
        .set('User-Agent', 'stepup-del-f-lock')
        .set('X-Forwarded-For', '203.0.113.81')
        .send({ email: userF.email, password: userF.password })
        .expect(200);
      for (let i = 0; i < 4; i++) {
        await request(app.getHttpServer())
          .post('/api/v1/auth/login/verify')
          .set('Origin', config.getOrThrow<string>('APP_URL'))
          .set('User-Agent', 'stepup-del-f-lock')
          .set('X-Forwarded-For', `203.0.113.${82 + i}`)
          .send({
            challengeId: challengeF.body.data.challengeId,
            code: '000000',
          })
          .expect(400);
      }
      await request(app.getHttpServer())
        .delete('/api/v1/users/me')
        .set('Authorization', `Bearer ${sessionF.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.86')
        .send({ password: userF.password, code: '000000' })
        .expect(429);

      await request(app.getHttpServer())
        .delete('/api/v1/users/me')
        .set('Authorization', `Bearer ${sessionF.accessToken}`)
        .set('X-Forwarded-For', '203.0.113.87')
        .send({
          password: userF.password,
          recoveryCode: userF.recoveryCodes[0],
        })
        .expect(200);

      const deletedF = await app
        .get(DataSource)
        .getRepository(UserEntity)
        .findOneByOrFail({ id: userF.user.id });
      expect(deletedF.status).toBe(UserStatus.DELETED);
      expect(deletedF.twoFactorEnabled).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('enforces SUPER_ADMIN-only ADMIN management and immediately invalidates demoted ADMIN Bearer tokens in Redis', async () => {
    const dataSource = app.get(DataSource);
    const userRepo = dataSource.getRepository(UserEntity);

    const superAdminEmail = `sa-rbac-${randomUUID()}@example.test`;
    const superAdminPass = 'SuperAdmin-Pass-1!';
    const superAdmin = await seedLoginUser(superAdminEmail, superAdminPass);
    await userRepo.update(
      { id: superAdmin.id },
      { role: SystemRoleEnum.SUPER_ADMIN },
    );

    const adminOneEmail = `admin-one-${randomUUID()}@example.test`;
    const adminOnePass = 'AdminOne-Pass-1!';
    const adminOne = await seedLoginUser(adminOneEmail, adminOnePass);
    await userRepo.update({ id: adminOne.id }, { role: SystemRoleEnum.ADMIN });

    const adminTwoEmail = `admin-two-${randomUUID()}@example.test`;
    const adminTwoPass = 'AdminTwo-Pass-1!';
    const adminTwo = await seedLoginUser(adminTwoEmail, adminTwoPass);
    await userRepo.update({ id: adminTwo.id }, { role: SystemRoleEnum.ADMIN });

    const superAdminSession = await loginAndCaptureSession(
      superAdminEmail,
      superAdminPass,
      'sa-rbac-agent',
      '203.0.113.120',
    );
    const adminOneSession = await loginAndCaptureSession(
      adminOneEmail,
      adminOnePass,
      'admin-one-agent',
      '203.0.113.121',
    );
    const adminTwoSession = await loginAndCaptureSession(
      adminTwoEmail,
      adminTwoPass,
      'admin-two-agent',
      '203.0.113.122',
    );

    // ADMIN cannot create an ADMIN (403)
    await request(app.getHttpServer())
      .post('/api/v1/admin/users')
      .set('Authorization', `Bearer ${adminOneSession.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.123')
      .send({
        email: `blocked-admin-${randomUUID()}@example.test`,
        password: 'BlockedAdmin-Pass-1!',
        role: SystemRoleEnum.ADMIN,
      })
      .expect(403);

    // ADMIN cannot update or delete a peer ADMIN (403)
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${adminTwo.id}`)
      .set('Authorization', `Bearer ${adminOneSession.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.124')
      .send({ role: SystemRoleEnum.USER })
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/api/v1/admin/users/${adminTwo.id}`)
      .set('Authorization', `Bearer ${adminOneSession.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.125')
      .expect(403);

    // SUPER_ADMIN demotes adminTwo to USER -> revokes PostgreSQL + Redis session immediately
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${adminTwo.id}`)
      .set('Authorization', `Bearer ${superAdminSession.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.126')
      .send({ role: SystemRoleEnum.USER })
      .expect(200);

    // Demoted adminTwo's still-unexpired Bearer token immediately gets 401 on next request
    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${adminTwoSession.accessToken}`)
      .set('X-Forwarded-For', '203.0.113.127')
      .expect(401);
  });

  it('caps existing-user signup/start AccountExists emails to 1 within 60s across distinct IPs', async () => {
    const email = `existing-bomb-${randomUUID()}@example.test`;
    await seedLoginUser(email, 'Existing-Bomb-Pass-1!');
    mailQueue.add.mockClear();

    for (let i = 0; i < 5; i++) {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/signup/start')
        .set('X-Forwarded-For', `203.0.113.${140 + i}`)
        .send({ email });
      expect(res.status).toBe(202);
    }

    const accountExistsJobs = mailQueue.add.mock.calls.filter(
      ([jobName]) => jobName === 'send-account-exists',
    );
    expect(accountExistsJobs).toHaveLength(1);
  });
});
