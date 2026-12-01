import 'reflect-metadata';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import type { OpenAPIObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { API_PREFIX } from '@common/constants/api.constants.js';
import { getRawEnvironment } from '@config/load-env.js';
import { QUEUE_NAMES } from '@infrastructure/queue/queue.constants.js';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import {
  SWAGGER_BEARER_AUTH,
  SWAGGER_OAUTH_HANDOFF_COOKIE_AUTH,
  SWAGGER_OAUTH_TX_COOKIE_AUTH,
  SWAGGER_REFRESH_COOKIE_AUTH,
  SWAGGER_SIGNUP_COOKIE_AUTH,
  SWAGGER_TAGS,
} from './swagger.constants.js';
import { createOpenApiDocument } from './swagger-setup.js';

const EXPECTED_OPERATIONS: ReadonlyArray<readonly [string, string]> = [
  // Health (3)
  ['get', '/api/v1/health'],
  ['get', '/api/v1/health/ready'],
  ['get', '/api/v1/health/queues'],

  // Auth (16)
  ['post', '/api/v1/auth/login'],
  ['post', '/api/v1/auth/login/verify'],
  ['post', '/api/v1/auth/login/recovery'],
  ['post', '/api/v1/auth/refresh'],
  ['post', '/api/v1/auth/logout'],
  ['post', '/api/v1/auth/signup/start'],
  ['post', '/api/v1/auth/signup/verify'],
  ['post', '/api/v1/auth/signup/resend'],
  ['post', '/api/v1/auth/signup/complete'],
  ['post', '/api/v1/auth/password-reset/request'],
  ['post', '/api/v1/auth/password-reset/validate'],
  ['post', '/api/v1/auth/password-reset/confirm'],
  ['post', '/api/v1/auth/change-password'],
  ['get', '/api/v1/auth/oauth/{provider}/authorize'],
  ['get', '/api/v1/auth/oauth/{provider}/callback'],
  ['post', '/api/v1/auth/oauth/exchange'],

  // Users (14)
  ['get', '/api/v1/users/me'],
  ['patch', '/api/v1/users/me'],
  ['delete', '/api/v1/users/me'],
  ['post', '/api/v1/users/me/email-change/request'],
  ['post', '/api/v1/users/me/email-change/resend'],
  ['post', '/api/v1/users/me/email-change/confirm'],
  ['post', '/api/v1/users/me/2fa/enable/request'],
  ['patch', '/api/v1/users/me/2fa/enable/confirm'],
  ['patch', '/api/v1/users/me/2fa/disable'],
  ['get', '/api/v1/users/me/2fa/recovery-codes/status'],
  ['post', '/api/v1/users/me/2fa/recovery-codes/regenerate'],
  ['get', '/api/v1/users/me/oauth'],
  ['post', '/api/v1/users/me/oauth/{provider}/link/start'],
  ['delete', '/api/v1/users/me/oauth/{provider}'],

  // Sessions (3)
  ['get', '/api/v1/sessions'],
  ['delete', '/api/v1/sessions'],
  ['delete', '/api/v1/sessions/{id}'],

  // Admin - auth-audit (3)
  ['get', '/api/v1/admin/auth-audit'],
  ['get', '/api/v1/admin/auth-audit/{id}'],
  ['delete', '/api/v1/admin/auth-audit/{id}'],

  // Admin - users (5)
  ['get', '/api/v1/admin/users'],
  ['get', '/api/v1/admin/users/{id}'],
  ['post', '/api/v1/admin/users'],
  ['patch', '/api/v1/admin/users/{id}'],
  ['delete', '/api/v1/admin/users/{id}'],
] as const;

function collectRefs(node: unknown, refs: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, refs);
    return refs;
  }
  if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        refs.push(value);
      } else {
        collectRefs(value, refs);
      }
    }
  }
  return refs;
}

describe('OpenAPI / Swagger specification completeness', () => {
  let app: NestFastifyApplication;
  let document: OpenAPIObject;
  let originalEnv: Record<string, string | undefined>;

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const envOverrides: Record<string, string> = {
      NODE_ENV: 'development',
      APP_NAME: 'Nest Auth Starter',
      APP_URL: 'http://localhost:3000',
      DB_URL: 'postgresql://test:test@localhost:5432/swagger_spec_test',
      JWT_ISSUER: 'http://localhost:3000',
      JWT_AUDIENCE: 'auth-starter',
      JWT_PRIVATE_KEY_PEM: privateKey
        .export({ type: 'pkcs8', format: 'pem' })
        .toString(),
      JWT_PUBLIC_KEY_PEM: publicKey
        .export({ type: 'spki', format: 'pem' })
        .toString(),
      JWT_KID: 'swagger-spec-kid',
      JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
      HMAC_PEPPERS: JSON.stringify({
        1: 'test-hmac-pepper-with-at-least-32-characters',
      }),
      REDIS_KEY_SECRET: 'test-redis-key-secret-with-at-least-32-characters',
      TOTP_ENCRYPTION_KEYS: JSON.stringify({
        1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      }),
      COOKIE_SECRET: 'test-cookie-secret-with-at-least-32-characters',
      COOKIE_SECURE: 'true',
      COOKIE_NAME: '__Secure-iam_rt',
      MAIL_FROM_ADDRESS: 'noreply@example.test',
      MAIL_PROVIDER: 'console',
    };

    const rawEnv = getRawEnvironment();
    originalEnv = Object.fromEntries(
      Object.keys(envOverrides).map((k) => [k, rawEnv[k]]),
    );
    Object.assign(rawEnv, envOverrides);

    const { AppModule } = await import('../../app.module.js');
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DataSource)
      .useValue({
        isInitialized: false,
        entityMetadatas: [],
        options: { type: 'postgres' },
        getRepository: vi.fn(() => ({})),
      })
      .overrideProvider(REDIS_CLIENT)
      .useValue({
        status: 'end',
        quit: vi.fn(async () => 'OK'),
        disconnect: vi.fn(),
      })
      .overrideProvider(getQueueToken(QUEUE_NAMES.MAIL))
      .useValue({ add: vi.fn() })
      .compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
      { logger: false },
    );
    app.setGlobalPrefix(API_PREFIX);
    document = createOpenApiDocument(app, {
      appName: 'Nest Auth Starter',
      appUrl: 'http://localhost:3000',
      refreshCookieName: '__Secure-iam_rt',
    });
  }, 20_000);

  afterAll(async () => {
    await app?.close();
    const rawEnv = getRawEnvironment();
    for (const [key, value] of Object.entries(originalEnv ?? {})) {
      if (value === undefined) delete rawEnv[key];
      else rawEnv[key] = value;
    }
  });

  it('documents all 39 HTTP operations across all 5 controllers with summaries, tags, and responses', () => {
    const actualOperations: Array<readonly [string, string]> = [];
    for (const [pathKey, pathItem] of Object.entries(document.paths)) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        const operation = pathItem?.[method];
        if (!operation) continue;
        actualOperations.push([method, pathKey]);
        expect(
          operation.summary,
          `${method.toUpperCase()} ${pathKey} missing summary`,
        ).toBeTruthy();
        expect(
          operation.tags?.length,
          `${method.toUpperCase()} ${pathKey} missing tags`,
        ).toBeGreaterThan(0);
        expect(
          Object.keys(operation.responses ?? {}).length,
          `${method.toUpperCase()} ${pathKey} missing responses`,
        ).toBeGreaterThan(0);
      }
    }

    expect(actualOperations).toHaveLength(EXPECTED_OPERATIONS.length);
    for (const [method, pathKey] of EXPECTED_OPERATIONS) {
      expect(
        document.paths[pathKey]?.[method as 'get' | 'post' | 'patch' | 'delete'],
        `Missing OpenAPI operation: ${method.toUpperCase()} ${pathKey}`,
      ).toBeDefined();
    }
  });

  it('registers all 5 security schemes and 5 module tags without dangling $ref pointers', () => {
    const securitySchemes = document.components?.securitySchemes ?? {};
    expect(Object.keys(securitySchemes).sort()).toEqual(
      [
        SWAGGER_BEARER_AUTH,
        SWAGGER_REFRESH_COOKIE_AUTH,
        SWAGGER_SIGNUP_COOKIE_AUTH,
        SWAGGER_OAUTH_TX_COOKIE_AUTH,
        SWAGGER_OAUTH_HANDOFF_COOKIE_AUTH,
      ].sort(),
    );

    const tagNames = (document.tags ?? []).map((t) => t.name);
    expect(tagNames).toEqual([
      SWAGGER_TAGS.AUTH,
      SWAGGER_TAGS.USERS,
      SWAGGER_TAGS.SESSIONS,
      SWAGGER_TAGS.ADMIN_AUTH_AUDIT,
      SWAGGER_TAGS.HEALTH,
    ]);

    const schemas = document.components?.schemas ?? {};
    const refs = collectRefs(document);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.startsWith('#/components/schemas/')).toBe(true);
      const schemaName = ref.replace('#/components/schemas/', '');
      expect(
        schemas[schemaName],
        `Dangling OpenAPI $ref: ${ref}`,
      ).toBeDefined();
    }
  });

  it('accurately models nullable string fields, union login responses, and cookie/bearer security requirements', () => {
    const schemas = document.components?.schemas ?? {};
    const auditSchema = schemas['AuthAuditRecordResponseDto'] as {
      properties?: Record<string, { type?: string; nullable?: boolean }>;
    };
    expect(auditSchema?.properties?.userId).toMatchObject({
      type: 'string',
      nullable: true,
    });
    expect(auditSchema?.properties?.ipAddress).toMatchObject({
      type: 'string',
      nullable: true,
    });

    // Login & OAuth exchange use oneOf union inside envelope
    const loginOk = document.paths['/api/v1/auth/login']?.post?.responses?.[
      '200'
    ] as { content?: Record<string, { schema?: unknown }> } | undefined;
    expect(JSON.stringify(loginOk)).toContain('SessionTokenResponseDto');
    expect(JSON.stringify(loginOk)).toContain('LoginChallengeResponseDto');
    expect(JSON.stringify(loginOk)).toContain('"oneOf"');

    // Cookie & Bearer security bindings
    expect(document.paths['/api/v1/auth/refresh']?.post?.security).toEqual([
      { [SWAGGER_REFRESH_COOKIE_AUTH]: [] },
    ]);
    expect(
      document.paths['/api/v1/auth/signup/complete']?.post?.security,
    ).toEqual([{ [SWAGGER_SIGNUP_COOKIE_AUTH]: [] }]);
    expect(
      document.paths['/api/v1/auth/oauth/exchange']?.post?.security,
    ).toEqual([{ [SWAGGER_OAUTH_HANDOFF_COOKIE_AUTH]: [] }]);
    expect(document.paths['/api/v1/users/me']?.get?.security).toEqual([
      { [SWAGGER_BEARER_AUTH]: [] },
    ]);
    expect(document.paths['/api/v1/admin/auth-audit']?.get?.security).toEqual([
      { [SWAGGER_BEARER_AUTH]: [] },
    ]);
    expect(document.paths['/api/v1/health']?.get?.security).toBeUndefined();
  });

  it('keeps exported openapi.json in sync when present on disk', () => {
    const exportedPath = resolve(process.cwd(), 'openapi.json');
    if (!existsSync(exportedPath)) return;

    const exported = JSON.parse(
      readFileSync(exportedPath, 'utf8'),
    ) as OpenAPIObject;
    expect(Object.keys(exported.paths).sort()).toEqual(
      Object.keys(document.paths).sort(),
    );
    expect(Object.keys(exported.components?.schemas ?? {}).sort()).toEqual(
      Object.keys(document.components?.schemas ?? {}).sort(),
    );
  });
});
