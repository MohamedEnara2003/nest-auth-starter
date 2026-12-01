import { z } from 'zod';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { API_PREFIX } from '@common/constants/api.constants.js';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@common/constants/password.constants.js';
import { isValidCidr } from '@common/utils/cidr.util.js';

/* -------------------------------------------------------------------------- */
/*  Constants                                                                 */
/* -------------------------------------------------------------------------- */

const MIN_PEPPER_LENGTH = 32;
const MIN_SECRET_LENGTH = 32;
const AES_256_KEY_BYTES = 32;
const HEX_KEY_PATTERN = /^[0-9a-f]{64}$/i;
const BASE64_KEY_PATTERN = /^[A-Za-z0-9+/]{43}=?$/;
const BASE64URL_KEY_PATTERN = /^[A-Za-z0-9_-]{43}=?$/;
const PLACEHOLDER_SECRET_PATTERN =
  /(?:replace-with-|changeme|your[-_]?secret|placeholder)/i;

/** Detects template placeholder strings or trivial single-character/zero-entropy secrets. */
export function isPlaceholderOrLowEntropySecret(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return true;
  if (PLACEHOLDER_SECRET_PATTERN.test(trimmed)) return true;
  if (new Set(trimmed).size < 4) return true;
  return false;
}

/** Decodes a 32-byte key from 64-char hex, base64, or base64url; returns null if invalid. */
export function parseTotpEncryptionKey(raw: string): Buffer | null {
  if (HEX_KEY_PATTERN.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  if (BASE64_KEY_PATTERN.test(raw)) {
    const buf = Buffer.from(raw, 'base64');
    if (
      buf.length === AES_256_KEY_BYTES &&
      (raw.endsWith('=')
        ? buf.toString('base64') === raw
        : buf.toString('base64').slice(0, 43) === raw)
    ) {
      return buf;
    }
    return null;
  }
  if (BASE64URL_KEY_PATTERN.test(raw)) {
    const buf = Buffer.from(raw, 'base64url');
    if (
      buf.length === AES_256_KEY_BYTES &&
      buf.toString('base64url') === raw.replace(/=+$/, '')
    ) {
      return buf;
    }
  }
  return null;
}

function parseJsonString(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Parses ".env" boolean strings ("false", "0", "no", "off") into real booleans.
 * `z.coerce.boolean()` can't be used: the non-empty string "false" is truthy in JS.
 */
const envBoolean = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === '')
      return defaultValue;
    if (typeof value === 'boolean') return value;
    const normalised = String(value).trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalised)) return true;
    if (['false', '0', 'no', 'off'].includes(normalised)) return false;
    return value;
  }, z.boolean());

/** Non-empty string with a message that names the variable. */
const requiredString = (name: string) =>
  z
    .string({ error: `${name} is required` })
    .min(1, { error: `${name} is required` });

const pemString = (name: string) =>
  requiredString(name).transform((value) => value.replace(/\\n/g, '\n'));

/** Required secret with a minimum length. */
const secret = (name: string, min = MIN_SECRET_LENGTH) =>
  requiredString(name).min(min, {
    error: `${name} must be at least ${min} characters`,
  });

/** Positive integer coerced from string, with default. */
const positiveInt = (defaultValue: number) =>
  z.coerce.number().int().positive().default(defaultValue);

/** Optional URL that treats blank/whitespace strings as unset. */
const optionalUrl = (name: string) =>
  z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.url({ error: `${name} must be a valid URL` }).optional(),
  );

/** Optional string that treats blank/whitespace strings as unset. */
const optionalNonEmptyString = () =>
  z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().trim().min(1).optional(),
  );

const optionalBootstrapEmail = z.preprocess(
  (value) =>
    typeof value === 'string' && value.trim() === ''
      ? undefined
      : typeof value === 'string'
        ? value.trim()
        : value,
  z.email().optional(),
);

const optionalBootstrapPassword = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z
    .string()
    .min(PASSWORD_MIN_LENGTH)
    .max(PASSWORD_MAX_LENGTH)
    .optional(),
);

/** Duration string like "15m", "30d". */
const duration = (name: string, example: string) =>
  z.string().regex(/^\d+[smhd]$/, {
    error: `${name} must be a duration (e.g., ${example})`,
  });

/** JWT expiry: positive seconds ("900") or duration ("10m"). */
const jwtExpiry = (name: string, example: string) =>
  z
    .string()
    .regex(/^\d+(?:[smhd])?$/, {
      error: `${name} must be a positive number of seconds or a duration (e.g., ${example})`,
    })
    .refine((value) => Number.parseInt(value, 10) > 0, {
      error: `${name} must be greater than zero`,
    });

const optionalEnvBoolean = () =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'boolean') return value;
    if (typeof value !== 'string') return value;
    const normalised = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalised)) return true;
    if (['false', '0', 'no', 'off'].includes(normalised)) return false;
    return value;
  }, z.boolean().optional());

/* -------------------------------------------------------------------------- */
/*  Section shapes                                                            */
/* -------------------------------------------------------------------------- */

const appShape = {
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: positiveInt(3000),
  // Bind address. Keep localhost for a workstation; set 0.0.0.0 in containers
  // and PaaS deployments, where the port must be reachable from outside the
  // network namespace.
  HOST: z.string().min(1).default('localhost'),
  APP_NAME: z.string().default('App'),
  APP_URL: requiredString('APP_URL').pipe(
    z.url({ error: 'APP_URL must be a valid URL' }),
  ),
  CORS_ORIGINS: z.string().default(''),
  SWAGGER_ENABLED: optionalEnvBoolean(),
  TURNSTILE_SECRET_KEY: optionalNonEmptyString(),
};

const databaseShape = {
  DB_URL: requiredString('DB_URL'),
  DB_POOL_MAX: z.coerce.number().int().positive().default(20),
  DB_IDLE_TIMEOUT_MS: positiveInt(30_000),
  DB_CONNECT_TIMEOUT_MS: positiveInt(5_000),
  ALLOW_INSECURE_INTERNAL_NETWORK: envBoolean(false),
  TRANSACTION_NESTED_GUARD: z.enum(['throw', 'log']).optional(),
};

const superAdminBootstrapShape = {
  SUPER_ADMIN_EMAIL: optionalBootstrapEmail,
  SUPER_ADMIN_PASS: optionalBootstrapPassword,
  SUPER_ADMIN_NAME: optionalNonEmptyString(),
};

const jwtShape = {
  JWT_ISSUER: requiredString('JWT_ISSUER'),
  JWT_AUDIENCE: requiredString('JWT_AUDIENCE'),
  JWT_PRIVATE_KEY_PEM: pemString('JWT_PRIVATE_KEY_PEM'),
  JWT_PUBLIC_KEY_PEM: pemString('JWT_PUBLIC_KEY_PEM'),
  JWT_KID: requiredString('JWT_KID'),
  JWT_PREVIOUS_PUBLIC_KEYS: z.string().default('{}'),

  JWT_REFRESH_TOKEN_EXPIRES_IN: jwtExpiry(
    'JWT_REFRESH_TOKEN_EXPIRES_IN',
    '604800 or 7d',
  ),
};

const PeppersRecordSchema = z
  .record(
    z.string().regex(/^[1-9]\d*$/, {
      error: 'Pepper version key must be a positive integer (1, 2, ...)',
    }),
    z.string().min(MIN_PEPPER_LENGTH, {
      error: `Each pepper secret must be at least ${MIN_PEPPER_LENGTH} characters`,
    }),
  )
  .refine((obj) => Object.keys(obj).length > 0, {
    error: 'HMAC_PEPPERS must contain at least one pepper version',
  });

const TotpKeysRecordSchema = z
  .record(
    z.string().regex(/^[1-9]\d*$/, {
      error:
        'TOTP encryption key version must be a positive integer (1, 2, ...)',
    }),
    z.string().refine((value) => parseTotpEncryptionKey(value) !== null, {
      error: 'Each TOTP encryption key must be a 32-byte hex or base64 string',
    }),
  )
  .refine((obj) => Object.keys(obj).length > 0, {
    error: 'TOTP_ENCRYPTION_KEYS must contain at least one key version',
  });

const cryptoShape = {
  HMAC_PEPPERS: z.preprocess(parseJsonString, PeppersRecordSchema),
  // Optional: highest version is auto-selected in the final transform
  HMAC_PEPPER_CURRENT: z.coerce.number().int().min(1).max(255).optional(),
  REDIS_KEY_SECRET: secret('REDIS_KEY_SECRET'),
  TOTP_ENCRYPTION_KEYS: z.preprocess(parseJsonString, TotpKeysRecordSchema),
  // Optional: highest version is auto-selected in the final transform
  TOTP_ENCRYPTION_KEY_CURRENT: z.coerce
    .number()
    .int()
    .min(1)
    .max(255)
    .optional(),
};

const argon2Shape = {
  ARGON2_MEMORY_KIB: z.coerce
    .number()
    .int()
    .min(4096, { error: 'ARGON2_MEMORY_KIB must be at least 4096 KiB (4 MB)' })
    .default(19456),
  ARGON2_TIME_COST: z.coerce.number().int().min(1).default(2),
  ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(64).default(1),
  ARGON2_MAX_CONCURRENCY: positiveInt(4),
  ARGON2_QUEUE_TIMEOUT_MS: positiveInt(10_000),
};

const authShape = {
  REUSE_GRACE_SECONDS: positiveInt(20),
  SESSION_ABSOLUTE_TTL: duration('SESSION_ABSOLUTE_TTL', '30d').default('30d'),
  MAX_ACTIVE_SESSIONS: positiveInt(10),

  OTP_EXPIRATION_TIME: positiveInt(300),
  MAX_RETRY_COUNT: positiveInt(5),
  OTP_RESEND_WINDOW_TIME: positiveInt(3600),
  MAX_RESEND_COUNT: positiveInt(5),
  SHORT_COOLDOWN_TIME: positiveInt(60),
  LONG_COOLDOWN_TIME: positiveInt(3600),

  LOGIN_MAX_FAILED_ATTEMPTS: positiveInt(5),
  LOGIN_FAILURE_WINDOW_SECONDS: positiveInt(900),
  LOGIN_LOCK_BASE_SECONDS: positiveInt(60),
  LOGIN_LOCK_MAX_SECONDS: positiveInt(3600),
  PASSWORD_RESET_TTL_SECONDS: positiveInt(3600),
  PASSWORD_RESET_PATH: z
    .string()
    .trim()
    .min(1)
    .refine((value) => value.startsWith('/'), {
      error: 'PASSWORD_RESET_PATH must start with /',
    })
    .default('/reset-password'),
  PASSWORD_RESET_RETENTION_DAYS: positiveInt(7),

  // TOTP & Recovery Codes
  TOTP_ISSUER: z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().trim().min(1).optional(),
  ),
  TOTP_WINDOW: z.coerce.number().int().min(0).max(2).default(1),
  TOTP_SETUP_TTL_SECONDS: positiveInt(600),
  TOTP_MAX_FAILED_ATTEMPTS: positiveInt(5),
  TOTP_LOCK_SECONDS: positiveInt(900),
  RECOVERY_CODE_MAX_FAILED_ATTEMPTS: positiveInt(5),
  RECOVERY_CODE_LOCK_SECONDS: positiveInt(900),

  AUTH_SIGNUP_IP_LIMIT: positiveInt(10),
  AUTH_SIGNUP_IP_TTL_SECONDS: positiveInt(300),
  AUTH_SIGNUP_IDENTIFIER_LIMIT: positiveInt(5),
  AUTH_SIGNUP_IDENTIFIER_TTL_SECONDS: positiveInt(300),
  AUTH_OTP_IP_LIMIT: positiveInt(20),
  AUTH_OTP_IP_TTL_SECONDS: positiveInt(300),
  AUTH_OTP_IDENTIFIER_LIMIT: positiveInt(10),
  AUTH_OTP_IDENTIFIER_TTL_SECONDS: positiveInt(300),
  AUTH_OTP_VERIFY_IP_LIMIT: positiveInt(10),
  AUTH_OTP_VERIFY_IP_TTL_SECONDS: positiveInt(300),
  AUTH_OTP_VERIFY_IDENTIFIER_LIMIT: positiveInt(5),
  AUTH_OTP_VERIFY_IDENTIFIER_TTL_SECONDS: positiveInt(300),
  AUTH_CHALLENGE_IDENTIFIER_LIMIT: positiveInt(5),
  AUTH_CHALLENGE_IDENTIFIER_TTL_SECONDS: positiveInt(300),
  AUTH_PASSWORD_RESET_IP_LIMIT: positiveInt(10),
  AUTH_PASSWORD_RESET_IP_TTL_SECONDS: positiveInt(300),
  AUTH_PASSWORD_RESET_IDENTIFIER_LIMIT: positiveInt(5),
  AUTH_PASSWORD_RESET_IDENTIFIER_TTL_SECONDS: positiveInt(300),
  AUTH_RESET_TOKEN_IDENTIFIER_LIMIT: positiveInt(5),
  AUTH_RESET_TOKEN_IDENTIFIER_TTL_SECONDS: positiveInt(300),
  AUTH_PASSWORD_CHANGE_IP_LIMIT: positiveInt(10),
  AUTH_PASSWORD_CHANGE_IP_TTL_SECONDS: positiveInt(300),
  AUTH_USER_IP_LIMIT: positiveInt(60),
  AUTH_USER_IP_TTL_SECONDS: positiveInt(60),
  AUTH_USER_IDENTIFIER_LIMIT: positiveInt(30),
  AUTH_USER_IDENTIFIER_TTL_SECONDS: positiveInt(60),
  AUTH_SENSITIVE_IP_LIMIT: positiveInt(10),
  AUTH_SENSITIVE_IP_TTL_SECONDS: positiveInt(300),
  AUTH_SENSITIVE_IDENTIFIER_LIMIT: positiveInt(5),
  AUTH_SENSITIVE_IDENTIFIER_TTL_SECONDS: positiveInt(300),
  AUTH_LOGIN_IP_LIMIT: positiveInt(20),
  AUTH_LOGIN_IP_TTL_SECONDS: positiveInt(300),
  AUTH_LOGIN_IDENTIFIER_LIMIT: positiveInt(10),
  AUTH_LOGIN_IDENTIFIER_TTL_SECONDS: positiveInt(300),
  AUTH_REFRESH_IP_LIMIT: positiveInt(60),
  AUTH_REFRESH_IP_TTL_SECONDS: positiveInt(60),
  AUTH_SESSIONS_IP_LIMIT: positiveInt(120),
  AUTH_SESSIONS_IP_TTL_SECONDS: positiveInt(60),
  AUTH_OAUTH_IP_LIMIT: positiveInt(20),
  AUTH_OAUTH_IP_TTL_SECONDS: positiveInt(300),
};

const throttlingShape = {
  THROTTLE_SHORT_TTL_SECONDS: positiveInt(10),
  THROTTLE_SHORT_LIMIT: positiveInt(15),
  THROTTLE_DEFAULT_TTL_SECONDS: positiveInt(60),
  THROTTLE_DEFAULT_LIMIT: positiveInt(100),
};

const queueShape = {
  QUEUE_WORKERS_ENABLED: envBoolean(true),
};

const cookieShape = {
  COOKIE_SECRET: secret('COOKIE_SECRET'),
  COOKIE_SECURE: envBoolean(true),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  COOKIE_PREFIX: z
    .string()
    .trim()
    .regex(/^[a-z0-9_-]{1,24}$/i, {
      error:
        'COOKIE_PREFIX must be 1-24 alphanumeric, underscore, or hyphen characters',
    })
    .default('iam'),
  COOKIE_NAME: z.string().optional(),
  COOKIE_DOMAIN: z.string().optional(),
};

const proxyShape = {
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).optional(),
  TRUST_PROXY_CIDRS: z
    .string()
    .optional()
    .superRefine((value, ctx) => {
      if (!value?.trim()) return;

      const cidrs = value.split(',').map((cidr) => cidr.trim());
      if (cidrs.some((cidr) => !isValidCidr(cidr))) {
        ctx.addIssue({
          code: 'custom',
          message:
            'TRUST_PROXY_CIDRS must be a comma-separated list of valid IPv4 or IPv6 CIDRs',
        });
      }
    }),
};

const geoIpShape = {
  GEOIP_ENABLED: envBoolean(true),
  DEV_MOCK_GEO_IP: z.string().optional(),
};

const googleShape = {
  GOOGLE_CLIENT_ID: optionalNonEmptyString(),
  GOOGLE_CLIENT_SECRET: optionalNonEmptyString(),
  GOOGLE_CALLBACK_URL: optionalUrl('GOOGLE_CALLBACK_URL'),
  OAUTH_FRONTEND_REDIRECT_URL: optionalUrl('OAUTH_FRONTEND_REDIRECT_URL'),
  OAUTH_FRONTEND_LINK_REDIRECT_URL: optionalUrl(
    'OAUTH_FRONTEND_LINK_REDIRECT_URL',
  ),
  OAUTH_STATE_TTL_SECONDS: positiveInt(300),
  OAUTH_HANDOFF_TTL_SECONDS: positiveInt(60),
  OAUTH_DISCOVERY_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(10_000)
    .default(5000),
  OAUTH_HTTP_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(10_000)
    .default(8000),
};

const redisShape = {
  REDIS_URL: z.string().optional(),
  REDIS_COMMAND_TIMEOUT_MS: positiveInt(5000),
  SESSION_RETENTION_DAYS: positiveInt(30),
};

const loggingShape = {
  LOG_LEVEL: z
    .enum(['error', 'warn', 'info', 'debug', 'verbose'])
    .default('info'),
  LOG_FILE_PATH: z.string().optional(),
};

const auditShape = {
  AUDIT_LOG_RETENTION_DAYS: z.coerce.number().int().min(7).max(3650).default(90),
  AUDIT_LOG_CRITICAL_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(7)
    .max(3650)
    .default(365),
  AUDIT_LOG_PRUNE_BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(50)
    .max(5000)
    .default(500),
  AUDIT_LOG_PRUNE_MAX_BATCHES: z.coerce
    .number()
    .int()
    .min(1)
    .max(10000)
    .default(200),
  AUDIT_QUERY_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(500)
    .max(30000)
    .default(5000),
  AUDIT_LOG_ENABLED: envBoolean(true),
};

/* -------------------------------------------------------------------------- */
/*  Mail                                                                      */
/* -------------------------------------------------------------------------- */

export const mailEnvSchema = z.object({
  MAIL_PROVIDER: z.enum(['console', 'mailpit', 'smtp']).default('console'),
  MAIL_FROM_ADDRESS: requiredString('MAIL_FROM_ADDRESS').pipe(
    z.email({ error: 'MAIL_FROM_ADDRESS must be a valid email' }),
  ),
  MAIL_FROM_NAME: z.string().default('No Reply'),
  MAIL_TIMEOUT_MS: positiveInt(8000),
  MAIL_RETRY_ATTEMPTS: positiveInt(3),
  MAIL_RETRY_BACKOFF_MS: positiveInt(500),
  MAILPIT_SMTP_HOST: z.string().default('127.0.0.1'),
  MAILPIT_SMTP_PORT: positiveInt(1025),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_SECURE: envBoolean(true),
});

export type MailEnv = z.infer<typeof mailEnvSchema>;

/* -------------------------------------------------------------------------- */
/*  Core schema                                                               */
/* -------------------------------------------------------------------------- */

const CoreEnvSchema = z.object({
  ...appShape,
  ...databaseShape,
  ...superAdminBootstrapShape,
  ...jwtShape,
  ...cryptoShape,
  ...argon2Shape,
  ...authShape,
  ...throttlingShape,
  ...queueShape,
  ...cookieShape,
  ...proxyShape,
  ...geoIpShape,
  ...googleShape,
  ...redisShape,
  ...loggingShape,
  ...auditShape,
});

type CoreEnv = z.infer<typeof CoreEnvSchema>;

/* -------------------------------------------------------------------------- */
/*  Cross-field rules                                                         */
/* -------------------------------------------------------------------------- */

const addIssue = (ctx: z.RefinementCtx, path: string, message: string) =>
  ctx.addIssue({ code: 'custom', message, path: [path] });

function validateCrossFields(
  data: CoreEnv & MailEnv,
  ctx: z.RefinementCtx,
): void {
  // Audit: critical retention must be at least standard retention
  if (data.AUDIT_LOG_CRITICAL_RETENTION_DAYS < data.AUDIT_LOG_RETENTION_DAYS) {
    addIssue(
      ctx,
      'AUDIT_LOG_CRITICAL_RETENTION_DAYS',
      'AUDIT_LOG_CRITICAL_RETENTION_DAYS must be greater than or equal to AUDIT_LOG_RETENTION_DAYS',
    );
  }

  // Crypto: HMAC_PEPPER_CURRENT and TOTP_ENCRYPTION_KEY_CURRENT must exist in their maps
  if (
    data.HMAC_PEPPER_CURRENT !== undefined &&
    !(String(data.HMAC_PEPPER_CURRENT) in data.HMAC_PEPPERS)
  ) {
    addIssue(
      ctx,
      'HMAC_PEPPER_CURRENT',
      `HMAC_PEPPER_CURRENT (${data.HMAC_PEPPER_CURRENT}) not found in HMAC_PEPPERS`,
    );
  }
  if (
    data.TOTP_ENCRYPTION_KEY_CURRENT !== undefined &&
    !(String(data.TOTP_ENCRYPTION_KEY_CURRENT) in data.TOTP_ENCRYPTION_KEYS)
  ) {
    addIssue(
      ctx,
      'TOTP_ENCRYPTION_KEY_CURRENT',
      `TOTP_ENCRYPTION_KEY_CURRENT (${data.TOTP_ENCRYPTION_KEY_CURRENT}) not found in TOTP_ENCRYPTION_KEYS`,
    );
  }

  // JWT: validate RS256 key material and key rotation entries.
  let privateKey: ReturnType<typeof createPrivateKey>;
  let publicKey: ReturnType<typeof createPublicKey>;
  try {
    privateKey = createPrivateKey(data.JWT_PRIVATE_KEY_PEM);
    publicKey = createPublicKey(data.JWT_PUBLIC_KEY_PEM);
  } catch {
    addIssue(
      ctx,
      'JWT_PRIVATE_KEY_PEM',
      'JWT_PRIVATE_KEY_PEM or JWT_PUBLIC_KEY_PEM is invalid',
    );
    return;
  }
  if (
    privateKey.asymmetricKeyType !== 'rsa' ||
    publicKey.asymmetricKeyType !== 'rsa'
  ) {
    addIssue(ctx, 'JWT_PRIVATE_KEY_PEM', 'JWT keys must be RSA keys');
  }
  const privatePublic = createPublicKey(privateKey)
    .export({ format: 'pem', type: 'spki' })
    .toString();
  const configuredPublic = publicKey
    .export({ format: 'pem', type: 'spki' })
    .toString();
  if (privatePublic !== configuredPublic) {
    addIssue(
      ctx,
      'JWT_PUBLIC_KEY_PEM',
      'JWT_PUBLIC_KEY_PEM must match JWT_PRIVATE_KEY_PEM',
    );
  }
  try {
    const previousKeys = JSON.parse(data.JWT_PREVIOUS_PUBLIC_KEYS) as unknown;
    if (
      !previousKeys ||
      typeof previousKeys !== 'object' ||
      Array.isArray(previousKeys)
    ) {
      throw new Error('not an object');
    }
    for (const [kid, pem] of Object.entries(previousKeys)) {
      if (!kid || typeof pem !== 'string') throw new Error('invalid key entry');
      const key = createPublicKey(pem);
      if (key.asymmetricKeyType !== 'rsa') throw new Error('not RSA');
    }
  } catch {
    addIssue(
      ctx,
      'JWT_PREVIOUS_PUBLIC_KEYS',
      'JWT_PREVIOUS_PUBLIC_KEYS must be a JSON map of kid to RSA public PEM',
    );
  }

  // Cookies: __Secure- prefix requires Secure flag
  if (data.COOKIE_NAME?.startsWith('__Secure-') && !data.COOKIE_SECURE) {
    addIssue(
      ctx,
      'COOKIE_NAME',
      'COOKIE_NAME starts with __Secure- but COOKIE_SECURE is false. Browser will reject the cookie.',
    );
  }
  if (data.COOKIE_SAME_SITE === 'none' && !data.COOKIE_SECURE) {
    addIssue(
      ctx,
      'COOKIE_SAME_SITE',
      'COOKIE_SAME_SITE=none requires COOKIE_SECURE=true',
    );
  }

  // Proxy: mutually exclusive
  if (data.TRUST_PROXY_HOPS !== undefined && data.TRUST_PROXY_CIDRS?.trim()) {
    addIssue(
      ctx,
      'TRUST_PROXY_HOPS',
      'TRUST_PROXY_HOPS and TRUST_PROXY_CIDRS are mutually exclusive. Set only one.',
    );
  }

  // Google OAuth: all-or-nothing + callback & redirect URL guards
  if (Boolean(data.GOOGLE_CLIENT_ID) !== Boolean(data.GOOGLE_CLIENT_SECRET)) {
    addIssue(
      ctx,
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set or both unset',
    );
  }
  if (data.GOOGLE_CLIENT_ID && !data.GOOGLE_CALLBACK_URL) {
    addIssue(
      ctx,
      'GOOGLE_CALLBACK_URL',
      'GOOGLE_CALLBACK_URL is required when GOOGLE_CLIENT_ID is set',
    );
  }
  if (data.GOOGLE_CALLBACK_URL) {
    const callbackUrl = new URL(data.GOOGLE_CALLBACK_URL);
    const expectedSuffix = `/${API_PREFIX}/auth/oauth/google/callback`;
    if (!callbackUrl.pathname.endsWith(expectedSuffix)) {
      addIssue(
        ctx,
        'GOOGLE_CALLBACK_URL',
        `GOOGLE_CALLBACK_URL pathname must end with ${expectedSuffix}`,
      );
    }
    if (data.NODE_ENV === 'production' && callbackUrl.protocol !== 'https:') {
      addIssue(
        ctx,
        'GOOGLE_CALLBACK_URL',
        'GOOGLE_CALLBACK_URL must use https:// in production',
      );
    }
  }

  const allowedOrigins = new Set(
    [data.APP_URL, ...data.CORS_ORIGINS.split(',')]
      .map((raw) => {
        try {
          return new URL(raw.trim()).origin;
        } catch {
          return '';
        }
      })
      .filter(Boolean),
  );
  for (const key of [
    'OAUTH_FRONTEND_REDIRECT_URL',
    'OAUTH_FRONTEND_LINK_REDIRECT_URL',
  ] as const) {
    const value = data[key];
    if (value && !allowedOrigins.has(new URL(value).origin)) {
      addIssue(ctx, key, `${key} origin must match APP_URL or CORS_ORIGINS`);
    }
  }

  if (data.NODE_ENV === 'production' && data.MAIL_PROVIDER !== 'smtp') {
    addIssue(ctx, 'MAIL_PROVIDER', 'MAIL_PROVIDER must be smtp in production');
  }
  if (data.NODE_ENV === 'production') {
    let databaseUrl: URL | undefined;
    try {
      databaseUrl = new URL(data.DB_URL);
      if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol)) {
        throw new Error('unsupported protocol');
      }
    } catch {
      addIssue(ctx, 'DB_URL', 'DB_URL must be a valid PostgreSQL URL');
    }

    if (
      !data.ALLOW_INSECURE_INTERNAL_NETWORK &&
      databaseUrl &&
      databaseUrl.searchParams.get('sslmode')?.toLowerCase() !== 'verify-full'
    ) {
      addIssue(
        ctx,
        'DB_URL',
        'DB_URL must verify the PostgreSQL server certificate with sslmode=verify-full in production',
      );
    }

    let redisUrl: URL | undefined;
    if (!data.REDIS_URL) {
      addIssue(ctx, 'REDIS_URL', 'REDIS_URL is required in production');
    } else {
      try {
        redisUrl = new URL(data.REDIS_URL);
        if (!['redis:', 'rediss:'].includes(redisUrl.protocol)) {
          throw new Error('unsupported protocol');
        }
      } catch {
        addIssue(ctx, 'REDIS_URL', 'REDIS_URL must be a valid Redis URL');
      }
    }

    if (!data.ALLOW_INSECURE_INTERNAL_NETWORK && redisUrl) {
      if (redisUrl.protocol !== 'rediss:') {
        addIssue(
          ctx,
          'REDIS_URL',
          'REDIS_URL must use rediss:// in production',
        );
      } else if (
        redisUrl.searchParams.get('rejectUnauthorized')?.toLowerCase() ===
        'false'
      ) {
        addIssue(
          ctx,
          'REDIS_URL',
          'REDIS_URL must not disable Redis certificate verification with rejectUnauthorized=false in production',
        );
      }
    }

    for (const [version, pepper] of Object.entries(data.HMAC_PEPPERS)) {
      if (isPlaceholderOrLowEntropySecret(pepper)) {
        ctx.addIssue({
          code: 'custom',
          path: ['HMAC_PEPPERS', version],
          message:
            'HMAC_PEPPERS must not contain placeholder or low-entropy values in production',
        });
      }
    }

    for (const [version, rawKey] of Object.entries(data.TOTP_ENCRYPTION_KEYS)) {
      const keyBuf = parseTotpEncryptionKey(rawKey);
      if (
        !keyBuf ||
        isPlaceholderOrLowEntropySecret(rawKey) ||
        new Set(keyBuf).size < 4
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['TOTP_ENCRYPTION_KEYS', version],
          message:
            'TOTP_ENCRYPTION_KEYS must use high-entropy random 32-byte keys in production',
        });
      }
    }

    if (isPlaceholderOrLowEntropySecret(data.COOKIE_SECRET)) {
      addIssue(
        ctx,
        'COOKIE_SECRET',
        'COOKIE_SECRET must not contain placeholder or low-entropy values in production',
      );
    }

    if (isPlaceholderOrLowEntropySecret(data.REDIS_KEY_SECRET)) {
      addIssue(
        ctx,
        'REDIS_KEY_SECRET',
        'REDIS_KEY_SECRET must not contain placeholder or low-entropy values in production',
      );
    }
  }
  if (data.MAIL_PROVIDER === 'smtp') {
    if (!data.SMTP_HOST) {
      addIssue(
        ctx,
        'SMTP_HOST',
        'SMTP_HOST is required when MAIL_PROVIDER=smtp',
      );
    }
    if (data.SMTP_PORT === undefined) {
      addIssue(
        ctx,
        'SMTP_PORT',
        'SMTP_PORT is required when MAIL_PROVIDER=smtp',
      );
    }
    if (!data.SMTP_USER) {
      addIssue(
        ctx,
        'SMTP_USER',
        'SMTP_USER is required when MAIL_PROVIDER=smtp',
      );
    }
    if (!data.SMTP_PASSWORD) {
      addIssue(
        ctx,
        'SMTP_PASSWORD',
        'SMTP_PASSWORD is required when MAIL_PROVIDER=smtp',
      );
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Final schema                                                              */
/* -------------------------------------------------------------------------- */

export const EnvSchema = z
  .intersection(CoreEnvSchema, mailEnvSchema)
  .superRefine(validateCrossFields)
  .transform((data) => {
    const highestPepper = Math.max(
      ...Object.keys(data.HMAC_PEPPERS).map(Number),
    );
    const highestTotpKey = Math.max(
      ...Object.keys(data.TOTP_ENCRYPTION_KEYS).map(Number),
    );
    const trimmedAppName = data.APP_NAME.trim();

    return {
      ...data,
      HMAC_PEPPER_CURRENT: data.HMAC_PEPPER_CURRENT ?? highestPepper,
      TOTP_ENCRYPTION_KEY_CURRENT:
        data.TOTP_ENCRYPTION_KEY_CURRENT ?? highestTotpKey,
      TOTP_ISSUER: data.TOTP_ISSUER ?? (trimmedAppName || 'App'),
      COOKIE_NAME:
        data.COOKIE_NAME ??
        (data.COOKIE_SECURE
          ? `__Secure-${data.COOKIE_PREFIX}_rt`
          : `${data.COOKIE_PREFIX}_rt`),
      OAUTH_FRONTEND_REDIRECT_URL:
        data.OAUTH_FRONTEND_REDIRECT_URL ??
        new URL('/auth/oauth/callback', data.APP_URL).toString(),
      OAUTH_FRONTEND_LINK_REDIRECT_URL:
        data.OAUTH_FRONTEND_LINK_REDIRECT_URL ??
        new URL('/settings/security', data.APP_URL).toString(),
      TRANSACTION_NESTED_GUARD:
        data.TRANSACTION_NESTED_GUARD ??
        (data.NODE_ENV === 'production' ? 'log' : 'throw'),
      SWAGGER_ENABLED: data.SWAGGER_ENABLED ?? data.NODE_ENV !== 'production',
    };
  });

export type EnvConfig = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  const result = EnvSchema.safeParse(config);
  if (!result.success) {
    const errors = result.error.issues.map(
      (issue) => `${issue.path.map(String).join('.')}: ${issue.message}`,
    );
    throw new Error(`Configuration validation failed:\n${errors.join('\n')}`);
  }
  return result.data;
}
