import { Test } from '@nestjs/testing';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import { generateKeyPairSync } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { QUEUE_NAMES } from '@infrastructure/queue/queue.constants.js';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import { getRawEnvironment } from '@config/load-env.js';

describe('AuthModule dependency wiring', () => {
  it('compiles the real module graph with only external I/O overridden', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const privatePem = privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const publicPem = publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
    const environment = {
      NODE_ENV: 'development',
      APP_URL: 'http://localhost:3000',
      DB_URL: 'postgresql://test:test@localhost:5432/auth_module_graph_test',
      JWT_ISSUER: 'test-issuer',
      JWT_AUDIENCE: 'test-audience',
      JWT_PRIVATE_KEY_PEM: privatePem,
      JWT_PUBLIC_KEY_PEM: publicPem,
      JWT_KID: 'module-test-kid',
      JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
      HMAC_PEPPERS: JSON.stringify({
        1: 'test-hmac-pepper-with-at-least-32-characters',
      }),
      REDIS_KEY_SECRET: 'test-redis-key-secret-with-at-least-32-characters',
      TOTP_ENCRYPTION_KEYS: JSON.stringify({
        1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      }),
      COOKIE_SECRET: 'test-cookie-secret-with-at-least-32-characters',
      MAIL_FROM_ADDRESS: 'no-reply@example.test',
      MAIL_PROVIDER: 'console',
    } satisfies Record<string, string>;
    const processEnvironment = getRawEnvironment();
    const originalEnvironment = Object.fromEntries(
      Object.keys(environment).map((key) => [key, processEnvironment[key]]),
    );

    Object.assign(processEnvironment, environment);
    try {
      const [
        { ConfigModule },
        { CommonModule },
        { CookieModule },
        { CustomJwtModule },
        { QueueModule },
        { AuthModule },
        { AuthService },
      ] = await Promise.all([
        import('@config/config.module.js'),
        import('@common/common.module.js'),
        import('@infrastructure/cookies/cookie.module.js'),
        import('@infrastructure/jwt/custom-jwt.module.js'),
        import('@infrastructure/queue/queue.module.js'),
        import('./auth.module.js'),
        import('./auth.service.js'),
      ]);
      const module = await Test.createTestingModule({
        imports: [
          EventEmitterModule.forRoot(),
          ConfigModule,
          CommonModule,
          CustomJwtModule,
          CookieModule,
          QueueModule,
          AuthModule,
        ],
      })
        .overrideProvider(DataSource)
        .useValue({
          isInitialized: false,
          entityMetadatas: [],
          options: { type: 'postgres' },
          getRepository: vi.fn(() => ({})),
        })
        .overrideProvider(REDIS_CLIENT)
        .useValue({ status: 'end' })
        .overrideProvider(getQueueToken(QUEUE_NAMES.MAIL))
        .useValue({ add: vi.fn() })
        .compile();

      expect(module.get(AuthService)).toBeInstanceOf(AuthService);
      await module.close();
    } finally {
      for (const [key, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) delete processEnvironment[key];
        else processEnvironment[key] = value;
      }
    }
  }, 30_000);
});
