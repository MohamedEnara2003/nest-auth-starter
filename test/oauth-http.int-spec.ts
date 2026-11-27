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
import Redis from 'ioredis';
import { Secret, TOTP } from 'otpauth';
import request, { type Response } from 'supertest';
import { DataSource } from 'typeorm';
import type { EnvConfig } from '@config/env.schema.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { installRequestContextHook } from '@common/http/request-context.hook.js';
import { RequestContextService } from '@common/context/request-context.service.js';
import { installAuthNoStoreHook } from '@common/http/auth-no-store.hook.js';
import { resetAuditLogs } from './helpers/reset-audit-logs.js';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { CustomJwtService } from '@infrastructure/jwt/custom-jwt.service.js';
import { MailJobName } from '@infrastructure/mail/types/mail.types.js';
import { QUEUE_NAMES } from '@infrastructure/queue/queue.constants.js';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import { UserCredentialEntity } from '@modules/iam/credentials/entities/user-credential.entity.js';
import { UserOAuthAccountEntity } from '@modules/iam/oauth/entities/user-oauth-account.entity.js';
import { GoogleOidcClientService } from '@modules/iam/oauth/services/google-oidc-client.service.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { UserTotpCredentialEntity } from '@modules/iam/totp/entities/user-totp-credential.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { UserStatus } from '@modules/iam/users/enums/user-status.enum.js';
import { MockOidcProvider } from './helpers/mock-oidc-provider.js';

function getSetCookies(res: Response): string[] {
  const header = res.headers['set-cookie'];
  if (!header) return [];
  return Array.isArray(header) ? header : [header];
}

function extractCookiePair(res: Response, cookieName: string): string {
  const cookies = getSetCookies(res);
  const match = cookies.find((cookie) => cookie.startsWith(`${cookieName}=`));
  if (!match) {
    throw new Error(`Expected Set-Cookie for ${cookieName}, got: ${cookies.join('; ')}`);
  }
  return match.split(';', 1)[0];
}

function extractFragmentParams(location: string): URLSearchParams {
  const hashIndex = location.indexOf('#');
  if (hashIndex < 0) return new URLSearchParams();
  return new URLSearchParams(location.slice(hashIndex + 1));
}

function generateTotpCode(base32Secret: string): string {
  const totp = new TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(base32Secret),
  });
  return totp.generate();
}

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

describe('Google OAuth HTTP integration', () => {
  const mockOidc = new MockOidcProvider();
  let app: NestFastifyApplication;
  let config: ConfigService;
  let dataSource: DataSource;
  let jwt: CustomJwtService;
  let appUrl: string;
  const createdEmails: string[] = [];
  const mailJobs: Array<{ name: string; data: Record<string, unknown> }> = [];
  const originalEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    const issuerUrl = await mockOidc.start();

    const envOverrides: Record<string, string> = {
      THROTTLE_SHORT_LIMIT: '1000',
      THROTTLE_DEFAULT_LIMIT: '1000',
      AUTH_OAUTH_IP_LIMIT: '1000',
      GOOGLE_CLIENT_ID: 'test-google-client-id',
      GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
      GOOGLE_CALLBACK_URL:
        'http://localhost:3000/api/v1/auth/oauth/google/callback',
    };
    for (const [key, value] of Object.entries(envOverrides)) {
      originalEnv[key] = process.env[key];
      process.env[key] = value;
    }

    const { AppModule } = await import('../src/app.module.js');

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(GoogleOidcClientService)
      .useFactory({
        factory: (cfg: ConfigService<EnvConfig, true>, logger: AppLogger) =>
          new GoogleOidcClientService(cfg, logger, {
            issuerUrl,
            allowInsecureRequests: true,
            discoveryCacheTtlMs: 60_000,
          }),
        inject: [ConfigService, AppLogger],
      })
      .compile();

    const queue = moduleRef.get<Queue>(getQueueToken(QUEUE_NAMES.MAIL));
    vi.spyOn(queue, 'add').mockImplementation(async (name, data) => {
      mailJobs.push({
        name: String(name),
        data: (data ?? {}) as Record<string, unknown>,
      });
      return { id: `mail-job-${mailJobs.length}` } as never;
    });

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

    dataSource = app.get(DataSource);
    await dataSource.synchronize();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    await clearThrottlerKeys(app.get<Redis>(REDIS_CLIENT));
    jwt = app.get(CustomJwtService);
  }, 30_000);

  afterEach(async () => {
    mailJobs.length = 0;
    mockOidc.reset();
    if (createdEmails.length > 0) {
      await dataSource
        .createQueryBuilder()
        .delete()
        .from(UserEntity)
        .where('email IN (:...emails)', { emails: createdEmails })
        .execute();
      createdEmails.length = 0;
    }
    await resetAuditLogs(dataSource);
    await clearThrottlerKeys(app.get<Redis>(REDIS_CLIENT));
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    await mockOidc.stop();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function seedPasswordUser(
    email: string,
    password: string,
    overrides: Partial<UserEntity> = {},
  ): Promise<UserEntity> {
    const normalized = email.trim().toLowerCase();
    createdEmails.push(normalized);
    const hashing = app.get(HashingService);
    const { hash, pepperVersion } = await hashing.hash(password);
    const userRepo = dataSource.getRepository(UserEntity);
    const user = await userRepo.save(
      userRepo.create({
        email: normalized,
        displayName: 'Seeded User',
        locale: SupportedLanguage.EN,
        emailVerifiedAt: new Date(),
        status: UserStatus.ACTIVE,
        ...overrides,
      }),
    );
    const credRepo = dataSource.getRepository(UserCredentialEntity);
    await credRepo.save(
      credRepo.create({
        userId: user.id,
        passwordHash: hash,
        pepperVersion,
      }),
    );
    return user;
  }

  async function runGoogleLoginCallback(params: {
    sub: string;
    email: string;
    name?: string;
    emailVerified?: boolean;
    userAgent?: string;
    ip?: string;
  }): Promise<{
    callbackRes: Response;
    handoffCode: string | null;
    handoffCookie: string | null;
    fragment: URLSearchParams;
  }> {
    const ua = params.userAgent ?? 'OAuth-Integration-Agent/1.0';
    const ip = params.ip ?? '203.0.113.100';

    const authRes = await request(app.getHttpServer())
      .get('/api/v1/auth/oauth/google/authorize')
      .set('User-Agent', ua)
      .set('X-Forwarded-For', ip)
      .expect(302);

    expect(authRes.headers['cache-control']).toBe('no-store');
    expect(authRes.headers['referrer-policy']).toBe('no-referrer');
    const googleUrl = new URL(authRes.headers.location);
    expect(googleUrl.searchParams.get('prompt')).toBe('select_account');
    expect(googleUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const state = googleUrl.searchParams.get('state')!;
    const nonce = googleUrl.searchParams.get('nonce')!;
    const txCookieName = config.get<boolean>('COOKIE_SECURE', true)
      ? '__Secure-oauth_tx'
      : 'oauth_tx';
    const handoffCookieName = config.get<boolean>('COOKIE_SECURE', true)
      ? '__Secure-oauth_handoff'
      : 'oauth_handoff';
    const txCookie = extractCookiePair(authRes, txCookieName);

    mockOidc.setNextTokenBehavior({
      claims: {
        sub: params.sub,
        email: params.email,
        email_verified: params.emailVerified ?? true,
        name: params.name ?? 'Google User',
        nonce,
      },
    });

    const callbackRes = await request(app.getHttpServer())
      .get(
        `/api/v1/auth/oauth/google/callback?code=mock-code-${randomUUID()}&state=${encodeURIComponent(state)}&scope=openid+email+profile&authuser=0`,
      )
      .set('User-Agent', ua)
      .set('X-Forwarded-For', ip)
      .set('Cookie', txCookie)
      .expect(302);

    expect(callbackRes.headers['cache-control']).toBe('no-store');
    expect(callbackRes.headers['referrer-policy']).toBe('no-referrer');
    const fragment = extractFragmentParams(callbackRes.headers.location);
    const handoffCode = fragment.get('code');
    const handoffCookie = handoffCode
      ? extractCookiePair(callbackRes, handoffCookieName)
      : null;

    return { callbackRes, handoffCode, handoffCookie, fragment };
  }

  it('provisions a passwordless Google user, exchanges handoff for session, blocks last-auth-method unlink before password check, and initializes password via reset', async () => {
    const email = `oauth-new-${randomUUID()}@example.test`;
    const sub = `google-sub-${randomUUID()}`;
    const ua = 'OAuth-New-User-Agent/1.0';
    createdEmails.push(email);

    const { callbackRes, handoffCode, handoffCookie } =
      await runGoogleLoginCallback({
        sub,
        email,
        name: 'Alice Google',
        userAgent: ua,
      });

    expect(callbackRes.headers.location).toMatch(
      /^http:\/\/localhost:3000\/auth\/oauth\/callback#code=/,
    );
    expect(handoffCode).toBeTruthy();
    expect(handoffCookie).toBeTruthy();

    // Missing Origin rejected by CookieCsrfGuard
    const noOrigin = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .set('User-Agent', ua)
      .set('Cookie', handoffCookie!)
      .send({ code: handoffCode })
      .expect(403);
    expect(noOrigin.body.errorCode).toBe(ErrorCode.AUTH_ORIGIN_REQUIRED);

    // Mismatched User-Agent rejected
    const badUa = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .set('Origin', appUrl)
      .set('User-Agent', 'Different-Browser/2.0')
      .set('Cookie', handoffCookie!)
      .send({ code: handoffCode })
      .expect(401);
    expect(badUa.body.errorCode).toBe(ErrorCode.AUTH_OAUTH_STATE_INVALID);

    // Valid exchange issues session + refresh cookie + clears oauth_handoff
    const exchangeRes = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .set('Origin', appUrl)
      .set('User-Agent', ua)
      .set('Cookie', handoffCookie!)
      .send({ code: handoffCode })
      .expect(200);

    const accessToken = exchangeRes.body.data.accessToken as string;
    expect(accessToken).toBeTruthy();
    const refreshCookieName = config.getOrThrow<string>('COOKIE_NAME');
    const handoffCookieName = config.get<boolean>('COOKIE_SECURE', true)
      ? '__Secure-oauth_handoff'
      : 'oauth_handoff';
    const cookies = getSetCookies(exchangeRes);
    expect(cookies.some((c) => c.startsWith(`${refreshCookieName}=`))).toBe(true);
    expect(cookies.some((c) => c.startsWith(`${handoffCookieName}=;`))).toBe(true);

    // Replay of the same handoff code is rejected
    const replayRes = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .set('Origin', appUrl)
      .set('User-Agent', ua)
      .set('Cookie', handoffCookie!)
      .send({ code: handoffCode })
      .expect(401);
    expect(replayRes.body.errorCode).toBe(ErrorCode.AUTH_OAUTH_STATE_INVALID);

    // DB invariants: emailVerifiedAt set, avatarUrl null, no password credential
    const user = await dataSource
      .getRepository(UserEntity)
      .findOneByOrFail({ email });
    expect(user.emailVerifiedAt).toBeInstanceOf(Date);
    expect(user.avatarUrl).toBeNull();
    const credCount = await dataSource
      .getRepository(UserCredentialEntity)
      .count({ where: { userId: user.id } });
    expect(credCount).toBe(0);

    // GET /users/me reports hasPassword: false
    const meBefore = await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(meBefore.body.data.hasPassword).toBe(false);

    // GET /users/me/oauth returns Google link without providerSubject
    const linkedRes = await request(app.getHttpServer())
      .get('/api/v1/users/me/oauth')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(linkedRes.body.data.accounts).toHaveLength(1);
    expect(linkedRes.body.data.accounts[0]).toMatchObject({
      provider: OAuthProvider.GOOGLE,
      providerEmail: email,
    });
    expect(linkedRes.body.data.accounts[0]).not.toHaveProperty('providerSubject');

    // Unlink last auth method returns 409 BEFORE password check (not 401!)
    const unlinkBlocked = await request(app.getHttpServer())
      .delete('/api/v1/users/me/oauth/google')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password: 'Not-Even-A-Password-1!' })
      .expect(409);
    expect(unlinkBlocked.body.errorCode).toBe(
      ErrorCode.AUTH_OAUTH_LAST_AUTH_METHOD,
    );

    // Passwordless user sets initial password via password-reset flow
    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/request')
      .send({ email })
      .expect(202);
    const resetMail = mailJobs.find(
      (job) => job.name === MailJobName.SEND_PASSWORD_RESET,
    );
    expect(resetMail).toBeDefined();
    const resetToken = new URL(resetMail!.data.resetUrl as string).searchParams.get(
      'token',
    )!;
    const newPassword = 'Initialized-Password-1!';
    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/confirm')
      .send({
        token: resetToken,
        newPassword,
        confirmPassword: newPassword,
      })
      .expect(200);

    // Login with the newly initialized password and verify hasPassword: true
    const passwordLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', appUrl)
      .set('User-Agent', ua)
      .send({ email, password: newPassword })
      .expect(200);
    const meAfter = await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${passwordLogin.body.data.accessToken}`)
      .expect(200);
    expect(meAfter.body.data.hasPassword).toBe(true);
  });

  it('keeps users.email immutable on returning login, enforces TOTP 2FA challenge, fails closed without TOTP credential, and rejects handoff if suspended mid-window', async () => {
    const email = `oauth-totp-${randomUUID()}@example.test`;
    const sub = `google-sub-totp-${randomUUID()}`;
    const ua = 'OAuth-TOTP-Agent/1.0';
    const password = 'OAuth-Totp-Password-1!';
    const user = await seedPasswordUser(email, password);

    const oauthRepo = dataSource.getRepository(UserOAuthAccountEntity);
    await oauthRepo.save(
      oauthRepo.create({
        userId: user.id,
        provider: OAuthProvider.GOOGLE,
        providerSubject: sub,
        providerEmail: email,
      }),
    );

    // Returning Google login with a different Google email does NOT mutate users.email
    const updatedGoogleEmail = `renamed-${randomUUID()}@example.test`;
    const firstReturn = await runGoogleLoginCallback({
      sub,
      email: updatedGoogleEmail,
      userAgent: ua,
    });
    const firstExchange = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .set('Origin', appUrl)
      .set('User-Agent', ua)
      .set('Cookie', firstReturn.handoffCookie!)
      .send({ code: firstReturn.handoffCode })
      .expect(200);
    const accessToken = firstExchange.body.data.accessToken as string;

    const reloadedUser = await dataSource
      .getRepository(UserEntity)
      .findOneByOrFail({ id: user.id });
    expect(reloadedUser.email).toBe(email);
    const reloadedLink = await oauthRepo.findOneByOrFail({
      userId: user.id,
      provider: OAuthProvider.GOOGLE,
    });
    expect(reloadedLink.providerEmail).toBe(updatedGoogleEmail);
    expect(reloadedLink.lastLoginAt).toBeInstanceOf(Date);

    // Enable TOTP 2FA on this user
    const setupRes = await request(app.getHttpServer())
      .post('/api/v1/users/me/2fa/enable/request')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password })
      .expect(200);
    const secret = setupRes.body.data.secret as string;
    await request(app.getHttpServer())
      .patch('/api/v1/users/me/2fa/enable/confirm')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ code: generateTotpCode(secret) })
      .expect(200);

    // Returning Google login now returns LoginChallengeResult (no session / refresh cookie)
    const totpCallback = await runGoogleLoginCallback({
      sub,
      email: updatedGoogleEmail,
      userAgent: ua,
    });
    const challengeRes = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .set('Origin', appUrl)
      .set('User-Agent', ua)
      .set('Cookie', totpCallback.handoffCookie!)
      .send({ code: totpCallback.handoffCode })
      .expect(200);

    expect(challengeRes.body.data).toMatchObject({
      requiresVerification: true,
      challengeId: expect.any(String),
      expiresAt: expect.any(String),
    });
    const refreshCookieName = config.getOrThrow<string>('COOKIE_NAME');
    expect(
      getSetCookies(challengeRes).some((c) =>
        c.startsWith(`${refreshCookieName}=`),
      ),
    ).toBe(false);

    // Fail-closed if twoFactorEnabled = true but TOTP credential row is missing
    await dataSource
      .getRepository(UserTotpCredentialEntity)
      .delete({ userId: user.id });
    const missingTotpCallback = await runGoogleLoginCallback({
      sub,
      email: updatedGoogleEmail,
      userAgent: ua,
    });
    const failClosedRes = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .set('Origin', appUrl)
      .set('User-Agent', ua)
      .set('Cookie', missingTotpCallback.handoffCookie!)
      .send({ code: missingTotpCallback.handoffCode })
      .expect(401);
    expect(failClosedRes.body.errorCode).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);

    // Suspended during 60s handoff window is rejected inside exchange transaction
    await dataSource
      .getRepository(UserEntity)
      .update({ id: user.id }, { twoFactorEnabled: false });
    const suspendWindowCallback = await runGoogleLoginCallback({
      sub,
      email: updatedGoogleEmail,
      userAgent: ua,
    });
    await dataSource
      .getRepository(UserEntity)
      .update({ id: user.id }, { status: UserStatus.SUSPENDED });

    const suspendedExchange = await request(app.getHttpServer())
      .post('/api/v1/auth/oauth/exchange')
      .set('Origin', appUrl)
      .set('User-Agent', ua)
      .set('Cookie', suspendWindowCallback.handoffCookie!)
      .send({ code: suspendWindowCallback.handoffCode })
      .expect(401);
    expect(suspendedExchange.body.errorCode).toBe(
      ErrorCode.AUTH_ACCOUNT_SUSPENDED,
    );
  });

  it('rejects email collisions without auto-linking, handles email_verified=false and access_denied state consumption', async () => {
    const activeEmail = `collision-active-${randomUUID()}@example.test`;
    await seedPasswordUser(activeEmail, 'Collision-Pass-1!');

    const collision = await runGoogleLoginCallback({
      sub: `sub-collision-${randomUUID()}`,
      email: activeEmail,
    });
    expect(collision.fragment.get('error')).toBe('account_link_required');

    const suspendedEmail = `collision-suspended-${randomUUID()}@example.test`;
    await seedPasswordUser(suspendedEmail, 'Collision-Pass-2!', {
      status: UserStatus.SUSPENDED,
    });
    const suspended = await runGoogleLoginCallback({
      sub: `sub-suspended-${randomUUID()}`,
      email: suspendedEmail,
    });
    expect(suspended.fragment.get('error')).toBe('account_suspended');

    const deletedEmail = `collision-deleted-${randomUUID()}@example.test`;
    await seedPasswordUser(deletedEmail, 'Collision-Pass-3!', {
      status: UserStatus.DELETED,
      deletedAt: new Date(),
    });
    const deleted = await runGoogleLoginCallback({
      sub: `sub-deleted-${randomUUID()}`,
      email: deletedEmail,
    });
    expect(deleted.fragment.get('error')).toBe('account_unavailable');

    const unverified = await runGoogleLoginCallback({
      sub: `sub-unverified-${randomUUID()}`,
      email: `unverified-${randomUUID()}@example.test`,
      emailVerified: false,
    });
    expect(unverified.fragment.get('error')).toBe('email_unverified');

    // access_denied consumes Redis state so replaying it fails with state_invalid
    const authRes = await request(app.getHttpServer())
      .get('/api/v1/auth/oauth/google/authorize')
      .expect(302);
    const state = new URL(authRes.headers.location).searchParams.get('state')!;
    const txCookieName = config.get<boolean>('COOKIE_SECURE', true)
      ? '__Secure-oauth_tx'
      : 'oauth_tx';
    const txCookie = extractCookiePair(authRes, txCookieName);

    const deniedRes = await request(app.getHttpServer())
      .get(
        `/api/v1/auth/oauth/google/callback?error=access_denied&state=${encodeURIComponent(state)}`,
      )
      .set('Cookie', txCookie)
      .expect(302);
    expect(extractFragmentParams(deniedRes.headers.location).get('error')).toBe(
      'access_denied',
    );

    const replayDenied = await request(app.getHttpServer())
      .get(
        `/api/v1/auth/oauth/google/callback?error=access_denied&state=${encodeURIComponent(state)}`,
      )
      .set('Cookie', txCookie)
      .expect(302);
    expect(
      extractFragmentParams(replayDenied.headers.location).get('error'),
    ).toBe('state_invalid');
  });

  it('supports authenticated linking, cross-user sub conflict, unlinking with OAUTH_UNLINKED revocation, and soft-delete cleanup', async () => {
    const emailA = `link-user-a-${randomUUID()}@example.test`;
    const emailB = `link-user-b-${randomUUID()}@example.test`;
    const password = 'Link-Password-1!';
    await seedPasswordUser(emailA, password);
    const userB = await seedPasswordUser(emailB, password);

    // Two sessions for userA so we can verify unlink preserves current session and revokes other
    const loginA1 = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', appUrl)
      .set('User-Agent', 'Session-A1')
      .send({ email: emailA, password })
      .expect(200);
    const loginA2 = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', appUrl)
      .set('User-Agent', 'Session-A2')
      .send({ email: emailA, password })
      .expect(200);
    const tokenA1 = loginA1.body.data.accessToken as string;
    const tokenA2 = loginA2.body.data.accessToken as string;
    const sidA2 = (await jwt.verifyAccessToken(tokenA2)).sid;

    // Wrong password rejected on link/start
    await request(app.getHttpServer())
      .post('/api/v1/users/me/oauth/google/link/start')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${tokenA1}`)
      .send({ password: 'Wrong-Password-1!' })
      .expect(401);

    // Valid link/start sets oauth_tx cookie and returns Google URL
    const linkStartA = await request(app.getHttpServer())
      .post('/api/v1/users/me/oauth/google/link/start')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${tokenA1}`)
      .send({ password })
      .expect(200);
    const linkAuthUrl = new URL(linkStartA.body.data.authorizationUrl as string);
    const linkStateA = linkAuthUrl.searchParams.get('state')!;
    const linkNonceA = linkAuthUrl.searchParams.get('nonce')!;
    const txCookieName = config.get<boolean>('COOKIE_SECURE', true)
      ? '__Secure-oauth_tx'
      : 'oauth_tx';
    const linkTxCookieA = extractCookiePair(linkStartA, txCookieName);

    const sharedSub = `google-shared-sub-${randomUUID()}`;
    mockOidc.setNextTokenBehavior({
      claims: {
        sub: sharedSub,
        email: emailA,
        email_verified: true,
        nonce: linkNonceA,
      },
    });
    const linkCbA = await request(app.getHttpServer())
      .get(
        `/api/v1/auth/oauth/google/callback?code=link-code-a&state=${encodeURIComponent(linkStateA)}`,
      )
      .set('Cookie', linkTxCookieA)
      .expect(302);
    expect(linkCbA.headers.location).toBe(
      `${appUrl}/settings/security#status=linked`,
    );
    expect(
      mailJobs.some(
        (job) =>
          job.name === MailJobName.SEND_OAUTH_NOTICE &&
          job.data.variant === 'linked',
      ),
    ).toBe(true);

    // Re-linking same provider returns 409 AUTH_OAUTH_ALREADY_LINKED
    const alreadyLinked = await request(app.getHttpServer())
      .post('/api/v1/users/me/oauth/google/link/start')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${tokenA1}`)
      .send({ password })
      .expect(409);
    expect(alreadyLinked.body.errorCode).toBe(
      ErrorCode.AUTH_OAUTH_ALREADY_LINKED,
    );

    // User B trying to link the same Google sub redirects #error=account_link_required
    const loginB = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', appUrl)
      .set('User-Agent', 'Session-B')
      .send({ email: emailB, password })
      .expect(200);
    const tokenB = loginB.body.data.accessToken as string;
    const linkStartB = await request(app.getHttpServer())
      .post('/api/v1/users/me/oauth/google/link/start')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ password })
      .expect(200);
    const linkAuthUrlB = new URL(
      linkStartB.body.data.authorizationUrl as string,
    );
    mockOidc.setNextTokenBehavior({
      claims: {
        sub: sharedSub,
        email: emailB,
        email_verified: true,
        nonce: linkAuthUrlB.searchParams.get('nonce')!,
      },
    });
    const linkCbB = await request(app.getHttpServer())
      .get(
        `/api/v1/auth/oauth/google/callback?code=link-code-b&state=${encodeURIComponent(linkAuthUrlB.searchParams.get('state')!)}`,
      )
      .set('Cookie', extractCookiePair(linkStartB, txCookieName))
      .expect(302);
    expect(extractFragmentParams(linkCbB.headers.location).get('error')).toBe(
      'account_link_required',
    );

    // Unlink on userA deletes link, keeps tokenA1 alive, revokes tokenA2 with OAUTH_UNLINKED, enqueues unlinked notice
    await request(app.getHttpServer())
      .delete('/api/v1/users/me/oauth/google')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${tokenA1}`)
      .send({ password })
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${tokenA1}`)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${tokenA2}`)
      .expect(401);

    const revokedA2 = await dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: sidA2 });
    expect(revokedA2.revokeReason).toBe(SessionRevokeReason.OAUTH_UNLINKED);
    expect(
      mailJobs.some(
        (job) =>
          job.name === MailJobName.SEND_OAUTH_NOTICE &&
          job.data.variant === 'unlinked',
      ),
    ).toBe(true);

    // Soft-delete cleans up linked OAuth accounts in the soft-delete transaction
    const oauthRepo = dataSource.getRepository(UserOAuthAccountEntity);
    await oauthRepo.save(
      oauthRepo.create({
        userId: userB.id,
        provider: OAuthProvider.GOOGLE,
        providerSubject: `google-sub-delete-${randomUUID()}`,
        providerEmail: emailB,
      }),
    );
    await request(app.getHttpServer())
      .delete('/api/v1/users/me')
      .set('Origin', appUrl)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ password })
      .expect(200);

    const remainingBLinks = await oauthRepo.count({
      where: { userId: userB.id },
    });
    expect(remainingBLinks).toBe(0);
    const deletedUserB = await dataSource
      .getRepository(UserEntity)
      .findOneByOrFail({ id: userB.id });
    expect(deletedUserB.status).toBe(UserStatus.DELETED);
  });
});
