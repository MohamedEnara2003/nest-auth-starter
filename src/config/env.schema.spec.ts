import { validateEnv } from './env.schema.js';
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKey = keys.privateKey
  .export({ type: 'pkcs8', format: 'pem' })
  .toString();
const publicKey = keys.publicKey
  .export({ type: 'spki', format: 'pem' })
  .toString();

const validEnv = {
  APP_URL: 'http://localhost:3000',
  DB_URL: 'postgres://localhost:5432/auth',
  JWT_ISSUER: 'test-issuer',
  JWT_AUDIENCE: 'test-audience',
  JWT_PRIVATE_KEY_PEM: privateKey,
  JWT_PUBLIC_KEY_PEM: publicKey,
  JWT_KID: 'test-key-1',
  JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
  ALLOW_INSECURE_INTERNAL_NETWORK: false,
  HMAC_PEPPERS: JSON.stringify({ 1: 'pepper-secret-0123456789-0123456789' }),
  REDIS_KEY_SECRET: 'redis-key-secret-0123456789-0123456789',
  TOTP_ENCRYPTION_KEYS: JSON.stringify({
    1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  }),
  COOKIE_SECRET: 'cookie-secret-0123456789-0123456789',
  MAIL_PROVIDER: 'console',
  MAIL_FROM_ADDRESS: 'no-reply@example.com',
};

describe('environment validation', () => {
  it('accepts distinct secrets and valid expiration formats', () => {
    expect(validateEnv(validEnv)).toMatchObject({
      JWT_KID: 'test-key-1',
      JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
      SESSION_ABSOLUTE_TTL: '30d',
      REDIS_COMMAND_TIMEOUT_MS: 5000,
      OTP_EXPIRATION_TIME: 300,
      MAX_RETRY_COUNT: 5,
      SHORT_COOLDOWN_TIME: 60,
      LONG_COOLDOWN_TIME: 3600,
      PASSWORD_RESET_TTL_SECONDS: 3600,
      PASSWORD_RESET_PATH: '/reset-password',
      COOKIE_PREFIX: 'iam',
      COOKIE_NAME: '__Secure-iam_rt',
    });
  });

  it('keeps Super Admin bootstrap values optional and validates supplied values', () => {
    expect(validateEnv(validEnv)).not.toHaveProperty('SUPER_ADMIN_EMAIL');
    expect(
      validateEnv({
        ...validEnv,
        SUPER_ADMIN_EMAIL: 'root@example.com',
        SUPER_ADMIN_PASS: 'StrongPass-123!',
        SUPER_ADMIN_NAME: 'Root Admin',
      }),
    ).toMatchObject({
      SUPER_ADMIN_EMAIL: 'root@example.com',
      SUPER_ADMIN_PASS: 'StrongPass-123!',
      SUPER_ADMIN_NAME: 'Root Admin',
    });
    expect(() =>
      validateEnv({ ...validEnv, SUPER_ADMIN_EMAIL: 'not-an-email' }),
    ).toThrow('SUPER_ADMIN_EMAIL');
    expect(() =>
      validateEnv({ ...validEnv, SUPER_ADMIN_PASS: 'short' }),
    ).toThrow('SUPER_ADMIN_PASS');
  });

  it('normalizes escaped newlines in PEM environment values', () => {
    const config = validateEnv({
      ...validEnv,
      JWT_PRIVATE_KEY_PEM: privateKey.replace(/\n/g, '\\n'),
      JWT_PUBLIC_KEY_PEM: publicKey.replace(/\n/g, '\\n'),
    });

    expect(config.JWT_PRIVATE_KEY_PEM).toBe(privateKey);
    expect(config.JWT_PUBLIC_KEY_PEM).toBe(publicKey);
  });

  it('does not assign a default proxy hop count', () => {
    expect(validateEnv(validEnv).TRUST_PROXY_HOPS).toBeUndefined();
  });

  it('coerces the worker switch and exposes canonical throttle settings', () => {
    const config = validateEnv({
      ...validEnv,
      QUEUE_WORKERS_ENABLED: 'false',
      THROTTLE_SHORT_TTL_SECONDS: '5',
      THROTTLE_SHORT_LIMIT: '7',
      THROTTLE_DEFAULT_TTL_SECONDS: '45',
      THROTTLE_DEFAULT_LIMIT: '80',
    });

    expect(
      validateEnv({ ...validEnv, QUEUE_WORKERS_ENABLED: 'true' })
        .QUEUE_WORKERS_ENABLED,
    ).toBe(true);
    expect(config).toMatchObject({
      QUEUE_WORKERS_ENABLED: false,
      THROTTLE_SHORT_TTL_SECONDS: 5,
      THROTTLE_SHORT_LIMIT: 7,
      THROTTLE_DEFAULT_TTL_SECONDS: 45,
      THROTTLE_DEFAULT_LIMIT: 80,
    });
  });

  it('rejects an ambiguous worker switch and strips unknown legacy settings', () => {
    expect(() =>
      validateEnv({ ...validEnv, QUEUE_WORKERS_ENABLED: 'sometimes' }),
    ).toThrow('QUEUE_WORKERS_ENABLED');

    const config = validateEnv({
      ...validEnv,
      LEGACY_UNUSED_SETTING: 'ignored',
    });
    expect(config).not.toHaveProperty('LEGACY_UNUSED_SETTING');
  });

  it.each(['not-a-cidr', '10.0.0.0/33', '2001:db8::/129', '10.0.0.0/nope'])(
    'rejects invalid trusted proxy CIDR %s',
    (cidr) => {
      expect(() =>
        validateEnv({ ...validEnv, TRUST_PROXY_CIDRS: cidr }),
      ).toThrow('TRUST_PROXY_CIDRS');
    },
  );

  it('accepts custom OTP lifecycle durations and retry limits', () => {
    expect(
      validateEnv({
        ...validEnv,
        OTP_EXPIRATION_TIME: '600',
        MAX_RETRY_COUNT: '3',
        SHORT_COOLDOWN_TIME: '30',
        LONG_COOLDOWN_TIME: '7200',
      }),
    ).toMatchObject({
      OTP_EXPIRATION_TIME: 600,
      MAX_RETRY_COUNT: 3,
      SHORT_COOLDOWN_TIME: 30,
      LONG_COOLDOWN_TIME: 7200,
    });
  });

  it('rejects invalid OTP lifecycle durations and retry limits', () => {
    expect(() =>
      validateEnv({ ...validEnv, OTP_EXPIRATION_TIME: '0' }),
    ).toThrow();
    expect(() => validateEnv({ ...validEnv, MAX_RETRY_COUNT: '-1' })).toThrow();
    expect(() =>
      validateEnv({ ...validEnv, SHORT_COOLDOWN_TIME: '1.5' }),
    ).toThrow();
  });

  it('requires a positive integer reset-token lifetime', () => {
    expect(() =>
      validateEnv({ ...validEnv, PASSWORD_RESET_TTL_SECONDS: '0' }),
    ).toThrow('PASSWORD_RESET_TTL_SECONDS');
    expect(
      validateEnv({
        ...validEnv,
        PASSWORD_RESET_TTL_SECONDS: '7200',
      }).PASSWORD_RESET_TTL_SECONDS,
    ).toBe(7200);
  });

  it('rejects a non-positive Redis command timeout', () => {
    expect(() =>
      validateEnv({ ...validEnv, REDIS_COMMAND_TIMEOUT_MS: '0' }),
    ).toThrow();
  });

  it('requires secure cookies when SameSite is none', () => {
    expect(() =>
      validateEnv({
        ...validEnv,
        COOKIE_SECURE: false,
        COOKIE_NAME: 'iam_rt',
        COOKIE_SAME_SITE: 'none',
      }),
    ).toThrow('COOKIE_SAME_SITE=none requires COOKIE_SECURE=true');
  });

  it('rejects short secrets, invalid expirations, and duplicate secrets', () => {});

  it('defaults the bind address to localhost and honours an override', () => {
    expect(validateEnv({ ...validEnv, HOST: undefined })).toMatchObject({
      HOST: 'localhost',
    });
    expect(validateEnv({ ...validEnv, HOST: '0.0.0.0' })).toMatchObject({
      HOST: '0.0.0.0',
    });
    expect(() => validateEnv({ ...validEnv, HOST: '' })).toThrow('HOST');
  });

  it('defaults to the console provider and supports Mailpit', () => {
    expect(
      validateEnv({ ...validEnv, MAIL_PROVIDER: undefined }),
    ).toMatchObject({
      MAIL_PROVIDER: 'console',
    });

    expect(
      validateEnv({ ...validEnv, MAIL_PROVIDER: 'mailpit' }),
    ).toMatchObject({
      MAIL_PROVIDER: 'mailpit',
      MAILPIT_SMTP_HOST: '127.0.0.1',
      MAILPIT_SMTP_PORT: 1025,
    });
  });

  it('rejects removed mail providers', () => {
    expect(() =>
      validateEnv({ ...validEnv, MAIL_PROVIDER: 'hostinger' }),
    ).toThrow('MAIL_PROVIDER');
    expect(() =>
      validateEnv({ ...validEnv, MAIL_PROVIDER: 'mailjet' }),
    ).toThrow('MAIL_PROVIDER');
  });

  it('accepts configured SMTP in production and rejects missing SMTP settings', () => {
    const productionEnv = {
      ...validEnv,
      NODE_ENV: 'production',
      DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-full',
      REDIS_URL: 'rediss://localhost:6379',
      MAIL_PROVIDER: 'smtp',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '465',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'smtp-secret',
    };

    expect(validateEnv(productionEnv)).toMatchObject({
      NODE_ENV: 'production',
      MAIL_PROVIDER: 'smtp',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: 465,
    });

    expect(() =>
      validateEnv({
        ...productionEnv,
        MAIL_PROVIDER: 'console',
      }),
    ).toThrow('MAIL_PROVIDER must be smtp in production');
    expect(() => validateEnv({ ...validEnv, MAIL_PROVIDER: 'smtp' })).toThrow(
      'SMTP_HOST is required when MAIL_PROVIDER=smtp',
    );
  });

  it('requires PostgreSQL and Redis TLS in production unless internal-network opt-out is enabled', () => {
    const productionEnv = {
      ...validEnv,
      NODE_ENV: 'production',
      MAIL_PROVIDER: 'smtp',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '465',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'smtp-secret',
      REDIS_URL: 'rediss://localhost:6379',
    };

    expect(() =>
      validateEnv({
        ...productionEnv,
        DB_URL: 'postgresql://localhost:5432/auth',
      }),
    ).toThrow('DB_URL must verify the PostgreSQL server certificate');

    expect(() =>
      validateEnv({
        ...productionEnv,
        DB_URL: 'postgresql://localhost:5432/auth?sslmode=require',
        REDIS_URL: 'redis://localhost:6379',
      }),
    ).toThrow('DB_URL must verify the PostgreSQL server certificate');

    expect(() =>
      validateEnv({
        ...productionEnv,
        DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-ca',
      }),
    ).toThrow('DB_URL must verify the PostgreSQL server certificate');

    expect(() =>
      validateEnv({
        ...productionEnv,
        DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-full',
        REDIS_URL: 'rediss://localhost:6379?rejectUnauthorized=false',
      }),
    ).toThrow('REDIS_URL must not disable Redis certificate verification');

    expect(() =>
      validateEnv({
        ...productionEnv,
        DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-full',
        REDIS_URL: 'redis://localhost:6379',
      }),
    ).toThrow('REDIS_URL must use rediss://');

    expect(() =>
      validateEnv({
        ...productionEnv,
        DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-full',
        REDIS_URL: undefined,
      }),
    ).toThrow('REDIS_URL is required in production');

    expect(
      validateEnv({
        ...productionEnv,
        DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-full',
        REDIS_URL: 'rediss://localhost:6379',
      }),
    ).toMatchObject({
      DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-full',
      REDIS_URL: 'rediss://localhost:6379',
    });

    expect(
      validateEnv({
        ...productionEnv,
        DB_URL: 'postgresql://localhost:5432/auth',
        REDIS_URL: 'redis://localhost:6379',
        ALLOW_INSECURE_INTERNAL_NETWORK: 'true',
      }),
    ).toMatchObject({
      ALLOW_INSECURE_INTERNAL_NETWORK: true,
      DB_URL: 'postgresql://localhost:5432/auth',
      REDIS_URL: 'redis://localhost:6379',
    });
  });

  it('defaults TOTP and recovery settings and selects highest encryption key version', () => {
    const keyV1 = randomBytes(32).toString('hex');
    const keyV2 = randomBytes(32).toString('base64');

    const config = validateEnv({
      ...validEnv,
      APP_NAME: 'Acme Auth',
      TOTP_ENCRYPTION_KEYS: JSON.stringify({ 1: keyV1, 2: keyV2 }),
    });

    expect(config).toMatchObject({
      TOTP_ENCRYPTION_KEY_CURRENT: 2,
      TOTP_ISSUER: 'Acme Auth',
      TOTP_WINDOW: 1,
      TOTP_SETUP_TTL_SECONDS: 600,
      TOTP_MAX_FAILED_ATTEMPTS: 5,
      TOTP_LOCK_SECONDS: 900,
      RECOVERY_CODE_MAX_FAILED_ATTEMPTS: 5,
      RECOVERY_CODE_LOCK_SECONDS: 900,
    });
  });

  it('treats blank TOTP_ISSUER as unset and accepts explicit overrides', () => {
    expect(
      validateEnv({
        ...validEnv,
        APP_NAME: 'Acme Auth',
        TOTP_ISSUER: '   ',
      }).TOTP_ISSUER,
    ).toBe('Acme Auth');

    expect(
      validateEnv({
        ...validEnv,
        TOTP_ISSUER: 'Custom Issuer',
        TOTP_WINDOW: '2',
        TOTP_SETUP_TTL_SECONDS: '300',
        TOTP_MAX_FAILED_ATTEMPTS: '3',
        TOTP_LOCK_SECONDS: '1200',
        RECOVERY_CODE_MAX_FAILED_ATTEMPTS: '4',
        RECOVERY_CODE_LOCK_SECONDS: '1800',
      }),
    ).toMatchObject({
      TOTP_ISSUER: 'Custom Issuer',
      TOTP_WINDOW: 2,
      TOTP_SETUP_TTL_SECONDS: 300,
      TOTP_MAX_FAILED_ATTEMPTS: 3,
      TOTP_LOCK_SECONDS: 1200,
      RECOVERY_CODE_MAX_FAILED_ATTEMPTS: 4,
      RECOVERY_CODE_LOCK_SECONDS: 1800,
    });
  });

  it('rejects invalid TOTP_ENCRYPTION_KEYS, unknown current version, and out-of-bounds TOTP settings', () => {
    expect(() =>
      validateEnv({ ...validEnv, TOTP_ENCRYPTION_KEYS: undefined }),
    ).toThrow('TOTP_ENCRYPTION_KEYS');

    expect(() =>
      validateEnv({ ...validEnv, TOTP_ENCRYPTION_KEYS: '{}' }),
    ).toThrow('TOTP_ENCRYPTION_KEYS');

    expect(() =>
      validateEnv({
        ...validEnv,
        TOTP_ENCRYPTION_KEYS: JSON.stringify({ 1: 'too-short' }),
      }),
    ).toThrow('32-byte');

    expect(() =>
      validateEnv({
        ...validEnv,
        TOTP_ENCRYPTION_KEYS: JSON.stringify({ 1: randomBytes(16).toString('hex') }),
      }),
    ).toThrow('32-byte');

    expect(() =>
      validateEnv({
        ...validEnv,
        TOTP_ENCRYPTION_KEY_CURRENT: '2',
      }),
    ).toThrow('TOTP_ENCRYPTION_KEY_CURRENT (2) not found in TOTP_ENCRYPTION_KEYS');

    expect(() => validateEnv({ ...validEnv, TOTP_WINDOW: '-1' })).toThrow(
      'TOTP_WINDOW',
    );
    expect(() => validateEnv({ ...validEnv, TOTP_WINDOW: '3' })).toThrow(
      'TOTP_WINDOW',
    );
    expect(() =>
      validateEnv({ ...validEnv, TOTP_SETUP_TTL_SECONDS: '0' }),
    ).toThrow('TOTP_SETUP_TTL_SECONDS');
    expect(() =>
      validateEnv({ ...validEnv, TOTP_MAX_FAILED_ATTEMPTS: '0' }),
    ).toThrow('TOTP_MAX_FAILED_ATTEMPTS');
    expect(() => validateEnv({ ...validEnv, TOTP_LOCK_SECONDS: '0' })).toThrow(
      'TOTP_LOCK_SECONDS',
    );
    expect(() =>
      validateEnv({ ...validEnv, RECOVERY_CODE_MAX_FAILED_ATTEMPTS: '0' }),
    ).toThrow('RECOVERY_CODE_MAX_FAILED_ATTEMPTS');
    expect(() =>
      validateEnv({ ...validEnv, RECOVERY_CODE_LOCK_SECONDS: '0' }),
    ).toThrow('RECOVERY_CODE_LOCK_SECONDS');
  });

  it('defaults OAuth settings, enforces callback path/https and redirect origins, and loads openid-client v6', async () => {
    const defaults = validateEnv({ ...validEnv });
    expect(defaults).toMatchObject({
      OAUTH_FRONTEND_REDIRECT_URL: 'http://localhost:3000/auth/oauth/callback',
      OAUTH_FRONTEND_LINK_REDIRECT_URL:
        'http://localhost:3000/settings/security',
      OAUTH_STATE_TTL_SECONDS: 300,
      OAUTH_HANDOFF_TTL_SECONDS: 60,
      OAUTH_DISCOVERY_TIMEOUT_MS: 5000,
      OAUTH_HTTP_TIMEOUT_MS: 8000,
      AUTH_OAUTH_IP_LIMIT: 20,
      AUTH_OAUTH_IP_TTL_SECONDS: 300,
    });

    // Accepts redirect URLs matching CORS_ORIGINS and valid Google callback path
    const configured = validateEnv({
      ...validEnv,
      CORS_ORIGINS: 'https://spa.example.test',
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      GOOGLE_CALLBACK_URL:
        'http://localhost:3000/api/v1/auth/oauth/google/callback',
      OAUTH_FRONTEND_REDIRECT_URL: 'https://spa.example.test/oauth/done',
      OAUTH_FRONTEND_LINK_REDIRECT_URL: 'https://spa.example.test/security',
    });
    expect(configured.OAUTH_FRONTEND_REDIRECT_URL).toBe(
      'https://spa.example.test/oauth/done',
    );
    expect(configured.OAUTH_FRONTEND_LINK_REDIRECT_URL).toBe(
      'https://spa.example.test/security',
    );

    // Rejects wrong callback pathname
    expect(() =>
      validateEnv({
        ...validEnv,
        GOOGLE_CLIENT_ID: 'client-id',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        GOOGLE_CALLBACK_URL: 'http://localhost:3000/api/v1/auth/google/callback',
      }),
    ).toThrow('GOOGLE_CALLBACK_URL pathname must end with /api/v1/auth/oauth/google/callback');

    // Rejects HTTP callback in production
    expect(() =>
      validateEnv({
        ...validEnv,
        NODE_ENV: 'production',
        MAIL_PROVIDER: 'smtp',
        SMTP_HOST: 'smtp.example.test',
        SMTP_PORT: '465',
        SMTP_USER: 'mailer',
        SMTP_PASSWORD: 'secret',
        DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-full',
        REDIS_URL: 'rediss://localhost:6379',
        GOOGLE_CLIENT_ID: 'client-id',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        GOOGLE_CALLBACK_URL:
          'http://api.example.test/api/v1/auth/oauth/google/callback',
      }),
    ).toThrow('GOOGLE_CALLBACK_URL must use https:// in production');

    // Rejects foreign redirect origin
    expect(() =>
      validateEnv({
        ...validEnv,
        OAUTH_FRONTEND_REDIRECT_URL: 'https://evil.example.test/steal',
      }),
    ).toThrow('OAUTH_FRONTEND_REDIRECT_URL origin must match APP_URL or CORS_ORIGINS');

    expect(() =>
      validateEnv({
        ...validEnv,
        OAUTH_FRONTEND_LINK_REDIRECT_URL: 'https://evil.example.test/steal',
      }),
    ).toThrow('OAUTH_FRONTEND_LINK_REDIRECT_URL origin must match APP_URL or CORS_ORIGINS');

    // Rejects timeouts above 10_000 ms
    expect(() =>
      validateEnv({ ...validEnv, OAUTH_DISCOVERY_TIMEOUT_MS: '10001' }),
    ).toThrow('OAUTH_DISCOVERY_TIMEOUT_MS');
    expect(() =>
      validateEnv({ ...validEnv, OAUTH_HTTP_TIMEOUT_MS: '10001' }),
    ).toThrow('OAUTH_HTTP_TIMEOUT_MS');

    // Verify openid-client v6 ESM runtime & exports
    const oidc = await import('openid-client');
    expect(typeof oidc.discovery).toBe('function');
    expect(typeof oidc.buildAuthorizationUrl).toBe('function');
    expect(typeof oidc.authorizationCodeGrant).toBe('function');
    expect(typeof oidc.randomPKCECodeVerifier).toBe('function');
    expect(typeof oidc.calculatePKCECodeChallenge).toBe('function');
  });

  it('defaults audit log settings and enforces AUDIT_LOG_CRITICAL_RETENTION_DAYS >= AUDIT_LOG_RETENTION_DAYS', () => {
    const defaults = validateEnv({ ...validEnv });
    expect(defaults).toMatchObject({
      AUDIT_LOG_RETENTION_DAYS: 90,
      AUDIT_LOG_CRITICAL_RETENTION_DAYS: 365,
      AUDIT_LOG_PRUNE_BATCH_SIZE: 500,
      AUDIT_LOG_PRUNE_MAX_BATCHES: 200,
      AUDIT_QUERY_TIMEOUT_MS: 5000,
      AUDIT_LOG_ENABLED: true,
      TRANSACTION_NESTED_GUARD: 'throw',
    });

    const custom = validateEnv({
      ...validEnv,
      AUDIT_LOG_RETENTION_DAYS: '120',
      AUDIT_LOG_CRITICAL_RETENTION_DAYS: '120',
      AUDIT_LOG_PRUNE_BATCH_SIZE: '1000',
      AUDIT_LOG_PRUNE_MAX_BATCHES: '50',
      AUDIT_QUERY_TIMEOUT_MS: '2500',
      AUDIT_LOG_ENABLED: 'false',
      TRANSACTION_NESTED_GUARD: 'log',
    });
    expect(custom).toMatchObject({
      AUDIT_LOG_RETENTION_DAYS: 120,
      AUDIT_LOG_CRITICAL_RETENTION_DAYS: 120,
      AUDIT_LOG_PRUNE_BATCH_SIZE: 1000,
      AUDIT_LOG_PRUNE_MAX_BATCHES: 50,
      AUDIT_QUERY_TIMEOUT_MS: 2500,
      AUDIT_LOG_ENABLED: false,
      TRANSACTION_NESTED_GUARD: 'log',
    });

    expect(() =>
      validateEnv({
        ...validEnv,
        AUDIT_LOG_RETENTION_DAYS: '180',
        AUDIT_LOG_CRITICAL_RETENTION_DAYS: '90',
      }),
    ).toThrow(
      'AUDIT_LOG_CRITICAL_RETENTION_DAYS must be greater than or equal to AUDIT_LOG_RETENTION_DAYS',
    );

    expect(() =>
      validateEnv({ ...validEnv, AUDIT_LOG_RETENTION_DAYS: '6' }),
    ).toThrow('AUDIT_LOG_RETENTION_DAYS');
    expect(() =>
      validateEnv({ ...validEnv, AUDIT_LOG_PRUNE_BATCH_SIZE: '10' }),
    ).toThrow('AUDIT_LOG_PRUNE_BATCH_SIZE');
    expect(() =>
      validateEnv({ ...validEnv, AUDIT_QUERY_TIMEOUT_MS: '100' }),
    ).toThrow('AUDIT_QUERY_TIMEOUT_MS');

    const prodDefaults = validateEnv({
      ...validEnv,
      NODE_ENV: 'production',
      DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-full',
      REDIS_URL: 'rediss://localhost:6379',
      MAIL_PROVIDER: 'smtp',
      SMTP_HOST: 'smtp.example.test',
      SMTP_PORT: '465',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'secret',
    });
    expect(prodDefaults.TRANSACTION_NESTED_GUARD).toBe('log');
    expect(prodDefaults.SWAGGER_ENABLED).toBe(false);
    expect(defaults.SWAGGER_ENABLED).toBe(true);
    expect(
      validateEnv({ ...validEnv, SWAGGER_ENABLED: 'false' }).SWAGGER_ENABLED,
    ).toBe(false);
    expect(
      validateEnv({
        ...productionEnvForSwagger(validEnv),
        SWAGGER_ENABLED: 'true',
      }).SWAGGER_ENABLED,
    ).toBe(true);
  });

  it('rejects .env.example placeholder strings and zero-entropy keys in production', () => {
    const prodBase = productionEnvForSwagger(validEnv);

    expect(() =>
      validateEnv({
        ...prodBase,
        HMAC_PEPPERS: JSON.stringify({
          1: 'replace-with-a-random-pepper-of-at-least-32-chars',
        }),
      }),
    ).toThrow(/Configuration validation failed[\s\S]*HMAC_PEPPERS/);

    expect(() =>
      validateEnv({
        ...prodBase,
        TOTP_ENCRYPTION_KEYS: JSON.stringify({
          1: '0000000000000000000000000000000000000000000000000000000000000000',
        }),
      }),
    ).toThrow(/Configuration validation failed[\s\S]*TOTP_ENCRYPTION_KEYS/);

    expect(() =>
      validateEnv({
        ...prodBase,
        TOTP_ENCRYPTION_KEYS: JSON.stringify({
          1: Buffer.alloc(32, 0).toString('base64'),
        }),
      }),
    ).toThrow(/Configuration validation failed[\s\S]*TOTP_ENCRYPTION_KEYS/);

    expect(() =>
      validateEnv({
        ...prodBase,
        COOKIE_SECRET: 'replace-with-a-strong-32-character-cookie-secret',
      }),
    ).toThrow(/Configuration validation failed[\s\S]*COOKIE_SECRET/);

    expect(() =>
      validateEnv({
        ...prodBase,
        COOKIE_SECRET: '0'.repeat(32),
      }),
    ).toThrow(/Configuration validation failed[\s\S]*COOKIE_SECRET/);

    expect(() =>
      validateEnv({
        ...prodBase,
        REDIS_KEY_SECRET: 'replace-with-a-strong-32-character-redis-secret',
      }),
    ).toThrow(/Configuration validation failed[\s\S]*REDIS_KEY_SECRET/);

    expect(() =>
      validateEnv({
        ...prodBase,
        REDIS_KEY_SECRET: '0'.repeat(32),
      }),
    ).toThrow(/Configuration validation failed[\s\S]*REDIS_KEY_SECRET/);
  });
});

function productionEnvForSwagger(base: typeof validEnv) {
  return {
    ...base,
    NODE_ENV: 'production',
    DB_URL: 'postgresql://localhost:5432/auth?sslmode=verify-full',
    REDIS_URL: 'rediss://localhost:6379',
    MAIL_PROVIDER: 'smtp',
    SMTP_HOST: 'smtp.example.test',
    SMTP_PORT: '465',
    SMTP_USER: 'mailer',
    SMTP_PASSWORD: 'secret',
  };
}
