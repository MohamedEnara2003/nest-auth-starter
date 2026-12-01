import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});

const deterministicEnv = {
  NODE_ENV: 'development',
  PORT: '3000',
  HOST: 'localhost',
  APP_NAME: 'Nest Auth Starter',
  APP_URL: 'http://localhost:3000',
  CORS_ORIGINS: '',
  SWAGGER_ENABLED: 'true',
  DB_URL: 'postgresql://export:export@localhost:5432/openapi_export',
  ALLOW_INSECURE_INTERNAL_NETWORK: 'false',
  JWT_ISSUER: 'http://localhost:3000',
  JWT_AUDIENCE: 'auth-starter',
  JWT_PRIVATE_KEY_PEM: privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString(),
  JWT_PUBLIC_KEY_PEM: publicKey
    .export({ type: 'spki', format: 'pem' })
    .toString(),
  JWT_KID: 'openapi-export-kid',
  JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
  HMAC_PEPPERS: JSON.stringify({
    1: 'openapi-export-pepper-secret-with-at-least-32-chars',
  }),
  REDIS_KEY_SECRET: 'openapi-export-redis-key-secret-with-at-least-32-chars',
  TOTP_ENCRYPTION_KEYS: JSON.stringify({
    1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  }),
  COOKIE_SECRET: 'openapi-export-cookie-secret-with-at-least-32-chars',
  COOKIE_SECURE: 'true',
  COOKIE_SAME_SITE: 'lax',
  COOKIE_NAME: '__Secure-iam_rt',
  MAIL_PROVIDER: 'console',
  MAIL_FROM_ADDRESS: 'noreply@example.test',
};

const { getRawEnvironment } = await import('../dist/config/load-env.js');
const rawEnv = getRawEnvironment();
Object.assign(rawEnv, deterministicEnv);

const [
  { AppModule },
  { API_PREFIX },
  { createOpenApiDocument },
  { QUEUE_NAMES },
  { REDIS_CLIENT },
] = await Promise.all([
  import('../dist/app.module.js'),
  import('../dist/common/constants/api.constants.js'),
  import('../dist/common/swagger/swagger-setup.js'),
  import('../dist/infrastructure/queue/queue.constants.js'),
  import('../dist/infrastructure/redis/constants/redis.constants.js'),
]);

const moduleRef = await Test.createTestingModule({
  imports: [AppModule],
})
  .overrideProvider(DataSource)
  .useValue({
    isInitialized: false,
    entityMetadatas: [],
    options: { type: 'postgres' },
    getRepository: () => ({}),
  })
  .overrideProvider(REDIS_CLIENT)
  .useValue({
    status: 'end',
    quit: async () => 'OK',
    disconnect: () => {},
  })
  .overrideProvider(getQueueToken(QUEUE_NAMES.MAIL))
  .useValue({ add: async () => ({}) })
  .compile();

const app = moduleRef.createNestApplication(new FastifyAdapter(), {
  logger: false,
});
app.setGlobalPrefix(API_PREFIX);

const document = createOpenApiDocument(app, {
  appName: deterministicEnv.APP_NAME,
  appUrl: deterministicEnv.APP_URL,
  refreshCookieName: deterministicEnv.COOKIE_NAME,
});

const outputPath = resolve(process.cwd(), 'openapi.json');
writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');

await app.close();

const operationCount = Object.values(document.paths ?? {}).reduce(
  (sum, pathItem) =>
    sum +
    Object.keys(pathItem).filter((method) =>
      ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'].includes(
        method,
      ),
    ).length,
  0,
);
const schemaCount = Object.keys(document.components?.schemas ?? {}).length;

process.stdout.write(
  `Exported OpenAPI ${document.openapi} specification to ${outputPath} (${operationCount} operations, ${schemaCount} schemas)\n`,
);
