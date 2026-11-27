import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import { ConfigService } from '@nestjs/config';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import type { FastifyInstance } from 'fastify';
import request from 'supertest';
import { API_PREFIX } from '@common/constants/api.constants.js';
import { installRequestContextHook } from '@common/http/request-context.hook.js';
import { RequestContextService } from '@common/context/request-context.service.js';
import { installAuthNoStoreHook } from '@common/http/auth-no-store.hook.js';
import { setupSwagger } from '@common/swagger/swagger-setup.js';
import {
  SWAGGER_JSON_PATH,
  SWAGGER_UI_PATH,
} from '@common/swagger/swagger.constants.js';
import { AppModule } from '../src/app.module.js';

describe('Health & Swagger E2E (Fastify + API_PREFIX)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({ trustProxy: true }),
    );
    const config = app.get(ConfigService);
    await app.register(fastifyCookie, {
      secret: config.getOrThrow<string>('COOKIE_SECRET'),
    });
    await app.register(fastifyHelmet, {
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: [`'none'`],
          frameAncestors: [`'none'`],
        },
      },
    });

    const fastifyInstance = app.getHttpAdapter().getInstance() as FastifyInstance;
    installRequestContextHook(fastifyInstance, app.get(RequestContextService));
    app.setGlobalPrefix(API_PREFIX);
    installAuthNoStoreHook(fastifyInstance);
    setupSwagger(app, {
      appName: 'Nest Auth Starter',
      appUrl: config.getOrThrow<string>('APP_URL'),
      refreshCookieName: config.getOrThrow<string>('COOKIE_NAME'),
    });

    await app.init();
    await fastifyInstance.ready();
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
        title: 'Nest Auth Starter API',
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
});
