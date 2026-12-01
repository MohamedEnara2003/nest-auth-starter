import { existsSync, readFileSync } from 'node:fs';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { parse } from 'dotenv';

const sharedEnv = existsSync('.env') ? parse(readFileSync('.env')) : {};
const developmentOverrides = existsSync('.env.development')
  ? parse(readFileSync('.env.development'))
  : {};
const developmentEnv = { ...sharedEnv, ...developmentOverrides };
const configuredDatabaseUrl = developmentEnv.DB_URL?.replace(
  /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
  (_placeholder, key: string) => {
    const value = developmentEnv[key];
    if (!value) {
      throw new Error(`Missing ${key} required to expand DB_URL`);
    }
    return encodeURIComponent(value);
  },
);
const isMigrationTest = process.env.MIGRATION_TEST_DB === 'true';
const databaseUrl = isMigrationTest
  ? (process.env.MIGRATION_TEST_DB_URL ??
    process.env.INTEGRATION_DB_URL ??
    configuredDatabaseUrl ??
    process.env.DB_URL)
  : (process.env.INTEGRATION_DB_URL ??
    configuredDatabaseUrl ??
    process.env.DB_URL);
if (!databaseUrl) {
  throw new Error(
    'Set INTEGRATION_DB_URL or configure DB_URL in .env or .env.development for integration tests',
  );
}

const testDatabaseUrl = new URL(databaseUrl);
if (isMigrationTest) {
  testDatabaseUrl.pathname = '/nest_auth_starter_migrations_integration_test';
} else if (!process.env.INTEGRATION_DB_URL) {
  testDatabaseUrl.pathname = '/nest_auth_starter_integration_test';
}
const databaseName = decodeURIComponent(testDatabaseUrl.pathname.slice(1));
if (!/^[A-Za-z0-9_]+_integration_test$/.test(databaseName)) {
  throw new Error(
    'Integration tests require a dedicated PostgreSQL database ending in _integration_test',
  );
}

const adminUrl = new URL(testDatabaseUrl);
adminUrl.pathname = '/postgres';
const admin = new Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
  const result = await admin.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [databaseName],
  );
  if (result.rowCount === 0) {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
  }
} finally {
  await admin.end();
}

const redisUrl = new URL(
  process.env.INTEGRATION_REDIS_URL ||
    developmentEnv.REDIS_URL ||
    'redis://127.0.0.1:6379',
);
if (!process.env.INTEGRATION_REDIS_URL) {
  redisUrl.pathname = '/15';
}
if (redisUrl.pathname !== '/15') {
  throw new Error('Integration tests require the isolated Redis database /15');
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const privatePem = privateKey
  .export({ type: 'pkcs8', format: 'pem' })
  .toString();
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const secret = () => randomBytes(32).toString('base64url');

Object.assign(process.env, {
  NODE_ENV: 'test',
  APP_URL: 'http://localhost:3000',
  DB_URL: testDatabaseUrl.toString(),
  REDIS_URL: redisUrl.toString(),
  JWT_ISSUER: 'integration-test',
  JWT_AUDIENCE: 'integration-test-client',
  JWT_PRIVATE_KEY_PEM: privatePem,
  JWT_PUBLIC_KEY_PEM: publicPem,
  JWT_KID: 'integration-test-key',
  JWT_PREVIOUS_PUBLIC_KEYS: '{}',
  JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
  HMAC_PEPPERS: JSON.stringify({ 1: secret(), 2: secret() }),
  HMAC_PEPPER_CURRENT: '2',
  REDIS_KEY_SECRET: secret(),
  TOTP_ENCRYPTION_KEYS: JSON.stringify({ 1: secret(), 2: secret() }),
  TOTP_ENCRYPTION_KEY_CURRENT: '2',
  COOKIE_SECRET: secret(),
  COOKIE_SECURE: 'true',
  COOKIE_SAME_SITE: 'lax',
  COOKIE_NAME: 'integration_refresh',
  MAIL_PROVIDER: 'console',
  MAIL_FROM_ADDRESS: 'no-reply@example.test',
  LOG_LEVEL: 'error',
});
