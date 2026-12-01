import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import { API_PREFIX } from '@common/constants/api.constants.js';
import { installAuthNoStoreHook } from '@common/http/auth-no-store.hook.js';
import { installRequestContextHook } from '@common/http/request-context.hook.js';
import { RequestContextService } from '@common/context/request-context.service.js';
import { setupSwagger } from '@common/swagger/swagger-setup.js';
import {
  SWAGGER_JSON_PATH,
  SWAGGER_UI_PATH,
} from '@common/swagger/swagger.constants.js';
import type { EnvConfig } from '@config/env.schema.js';
import { resolveFastifyTrustProxy } from '@config/fastify-trust-proxy.js';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';

export const HTTP_BODY_LIMIT_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const KEEP_ALIVE_TIMEOUT_MS = 65_000;

export function createFastifyAdapter(env: EnvConfig): FastifyAdapter {
  return new FastifyAdapter({
    trustProxy: resolveFastifyTrustProxy(env),
    bodyLimit: HTTP_BODY_LIMIT_BYTES,
    requestTimeout: REQUEST_TIMEOUT_MS,
    keepAliveTimeout: KEEP_ALIVE_TIMEOUT_MS,
  });
}

export async function configureApp(
  app: NestFastifyApplication,
  env: EnvConfig,
): Promise<void> {
  await app.register(fastifyCookie, { secret: env.COOKIE_SECRET });

  const fastify = app.getHttpAdapter().getInstance() as FastifyInstance;
  installRequestContextHook(fastify, app.get(RequestContextService));

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: [`'none'`],
        frameAncestors: [`'none'`],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-site' },
    dnsPrefetchControl: { allow: false },
    frameguard: { action: 'deny' },
    hidePoweredBy: true,
    hsts:
      env.NODE_ENV === 'production' && env.COOKIE_SECURE
        ? { maxAge: 63072000, includeSubDomains: true, preload: false }
        : false,
    ieNoOpen: true,
    noSniff: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
  installAuthNoStoreHook(fastify);
  app.setGlobalPrefix(API_PREFIX);

  const corsOrigins = [
    env.APP_URL,
    ...env.CORS_ORIGINS.split(',').map((origin) => origin.trim()),
  ].filter(Boolean);
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept-Language',
      'X-Request-Id',
      'X-Requested-With',
      'X-Device-Id',
      'Origin',
    ],
    exposedHeaders: [
      'X-Request-Id',
      'Content-Language',
      'Retry-After',
      'WWW-Authenticate',
    ],
    maxAge: 600,
  });

  if (env.SWAGGER_ENABLED) {
    setupSwagger(app, {
      appName: env.APP_NAME,
      appUrl: env.APP_URL,
      refreshCookieName: env.COOKIE_NAME,
    });
  }
}

export function logSwaggerUrls(
  env: EnvConfig,
  log: (message: string) => void,
): void {
  if (!env.SWAGGER_ENABLED) return;
  log(
    `Swagger UI available at ${env.APP_URL}/${API_PREFIX}/${SWAGGER_UI_PATH} (OpenAPI JSON: ${env.APP_URL}/${API_PREFIX}/${SWAGGER_JSON_PATH})`,
  );
}
