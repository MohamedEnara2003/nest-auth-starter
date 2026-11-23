import fastifyCookie from '@fastify/cookie';
import { ConfigService } from '@nestjs/config';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import type { FastifyInstance } from 'fastify';
import request from 'supertest';
import { API_PREFIX } from '@common/constants/api.constants.js';
import { installRequestContextHook } from '@common/context/request-context.hook.js';
import { RequestContextService } from '@common/context/request-context.service.js';
import { installAuthNoStoreHook } from '@common/utils/auth-no-store.hook.js';
import { AppModule } from '../src/app.module.js';

describe('Health E2E (Fastify + API_PREFIX)', () => {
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

    const fastifyInstance = app.getHttpAdapter().getInstance() as FastifyInstance;
    installRequestContextHook(fastifyInstance, app.get(RequestContextService));
    app.setGlobalPrefix(API_PREFIX);
    installAuthNoStoreHook(fastifyInstance);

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
});
