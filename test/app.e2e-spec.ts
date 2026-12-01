import {
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { API_PREFIX } from '@common/constants/api.constants.js';
import {
  SWAGGER_JSON_PATH,
  SWAGGER_UI_PATH,
} from '@common/swagger/swagger.constants.js';
import { configureApp, createFastifyAdapter } from '../src/app.bootstrap.js';
import { AppModule } from '../src/app.module.js';
import { validateEnv } from '../src/config/env.schema.js';

describe('Health & Swagger E2E (Fastify + API_PREFIX)', () => {
  let app: NestFastifyApplication;
  const env = validateEnv(process.env);

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      createFastifyAdapter(env),
    );
    await configureApp(app, env);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  it('GET /api/v1/health returns 200 liveness envelope', async () => {
    const res = await request(app.getHttpServer())
      .get(`/${API_PREFIX}/health`)
      .expect(200);

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      success: true,
      statusCode: 200,
      data: {
        status: 'ok',
      },
      path: `/${API_PREFIX}/health`,
    });
  });

  it('GET /api/v1/health/ready returns 200 readiness when PostgreSQL and Redis are up', async () => {
    const res = await request(app.getHttpServer())
      .get(`/${API_PREFIX}/health/ready`)
      .expect(200);

    expect(res.body).toMatchObject({
      success: true,
      statusCode: 200,
      data: {
        status: 'ok',
        checks: {
          database: 'up',
          redis: 'up',
        },
      },
      path: `/${API_PREFIX}/health/ready`,
    });
  });

  it('serves Swagger UI at /api/v1/docs with scoped CSP while keeping strict CSP on API routes', async () => {
    const healthRes = await request(app.getHttpServer())
      .get(`/${API_PREFIX}/health`)
      .expect(200);
    expect(healthRes.headers['content-security-policy']).toBe(
      "default-src 'none';frame-ancestors 'none'",
    );

    const uiRes = await request(app.getHttpServer())
      .get(`/${API_PREFIX}/${SWAGGER_UI_PATH}`)
      .expect(200);
    expect(uiRes.headers['content-type']).toContain('text/html');
    expect(uiRes.headers['content-security-policy']).toContain(
      "script-src 'self'",
    );
    expect(uiRes.text).toContain('swagger-ui');

    const jsonRes = await request(app.getHttpServer())
      .get(`/${API_PREFIX}/${SWAGGER_JSON_PATH}`)
      .expect(200);
    expect(jsonRes.headers['content-type']).toContain('application/json');
    expect(jsonRes.body).toMatchObject({
      openapi: '3.0.0',
      info: {
        title: `${env.APP_NAME} API`,
        version: '1.0.0',
      },
    });
    expect(Object.keys(jsonRes.body.paths ?? {})).toContain(
      `/${API_PREFIX}/auth/login`,
    );
    expect(Object.keys(jsonRes.body.paths ?? {})).toContain(
      `/${API_PREFIX}/users/me`,
    );
    expect(Object.keys(jsonRes.body.paths ?? {})).toContain(
      `/${API_PREFIX}/sessions`,
    );
    expect(Object.keys(jsonRes.body.paths ?? {})).toContain(
      `/${API_PREFIX}/admin/auth-audit`,
    );
  });

  it('rejects JSON bodies larger than 64 KiB with the standard error envelope', async () => {
    const response = await request(app.getHttpServer())
      .post(`/${API_PREFIX}/auth/login`)
      .set('Origin', env.APP_URL)
      .set('Content-Type', 'application/json')
      .send(`{"email":"${'a'.repeat(70 * 1024)}","password":"irrelevant"}`)
      .expect(413);

    expect(response.body).toMatchObject({
      success: false,
      statusCode: 413,
      errorCode: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('requires Origin on signup completion even without cookies', async () => {
    const response = await request(app.getHttpServer())
      .post(`/${API_PREFIX}/auth/signup/complete`)
      .send({})
      .expect(403);

    expect(response.body).toMatchObject({
      success: false,
      statusCode: 403,
      errorCode: 'AUTH_ORIGIN_REQUIRED',
    });
  });

  it('returns exact CORS allow headers only for configured origins', async () => {
    const allowed = await request(app.getHttpServer())
      .options(`/${API_PREFIX}/auth/login`)
      .set('Origin', env.APP_URL)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,authorization')
      .expect(204);

    expect(allowed.headers['access-control-allow-origin']).toBe(env.APP_URL);
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');
    expect(allowed.headers['access-control-allow-methods']).toBe(
      'GET, POST, PATCH, DELETE, OPTIONS',
    );
    expect(
      allowed.headers['access-control-allow-headers']
        .split(',')
        .map((header: string) => header.trim().toLowerCase()),
    ).toEqual([
      'content-type',
      'authorization',
      'accept-language',
      'x-request-id',
      'x-requested-with',
      'x-device-id',
      'origin',
    ]);

    const denied = await request(app.getHttpServer())
      .options(`/${API_PREFIX}/auth/login`)
      .set('Origin', 'https://not-allowed.example')
      .set('Access-Control-Request-Method', 'POST')
      .expect(204);
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});
