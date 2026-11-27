import {
  getPreStartThreadpoolSize,
  getRawEnvironment,
} from './config/load-env.js';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import { AppModule } from './app.module.js';
import { AppLogger } from './common/logger/logger.service.js';
import { API_PREFIX } from './common/constants/api.constants.js';
import { installRequestContextHook } from './common/http/request-context.hook.js';
import { RequestContextService } from './common/context/request-context.service.js';
import { getEnv } from './config/configuration.js';
import { installAuthNoStoreHook } from './common/http/auth-no-store.hook.js';
import { setupSwagger } from './common/swagger/swagger-setup.js';
import {
  SWAGGER_JSON_PATH,
  SWAGGER_UI_PATH,
} from './common/swagger/swagger.constants.js';
import { warnIfInsecureInternalNetwork } from './config/checks/insecure-network-warning.js';
import { validateEnv } from './config/env.schema.js';
import { configureGeo } from './common/helpers/geo.helper.js';
import { warnIfInsufficientThreadpoolSize } from './config/checks/threadpool-warning.js';
import {
  resolveFastifyTrustProxy,
  warnIfProductionProxyTrustUnset,
} from './config/fastify-trust-proxy.js';

async function bootstrap(): Promise<void> {
  const env = validateEnv(getRawEnvironment());
  configureGeo({
    enabled: env.GEOIP_ENABLED,
    mockIp: env.DEV_MOCK_GEO_IP,
    allowMock: env.NODE_ENV !== 'production',
  });
  const fastifyAdapter = new FastifyAdapter({
    trustProxy: resolveFastifyTrustProxy(env),
    bodyLimit: 100 * 1024, // 100kb
    requestTimeout: 30_000, // total time to receive the full request (anti-Slowloris)
    keepAliveTimeout: 65_000, // must be > load balancer idle timeout (ALB = 60s)
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    fastifyAdapter,
    {
      bufferLogs: true,
    },
  );

  const config = app.get(ConfigService);
  const logger = await app.resolve(AppLogger);
  app.useLogger(logger);

  warnIfInsufficientThreadpoolSize(
    getPreStartThreadpoolSize(),
    config.getOrThrow<number>('ARGON2_MAX_CONCURRENCY'),
    logger,
  );

  warnIfProductionProxyTrustUnset(env, logger);

  warnIfInsecureInternalNetwork(
    config.get<string>('NODE_ENV'),
    config.get<boolean>('ALLOW_INSECURE_INTERNAL_NETWORK'),
    {
      warn: (message) => logger.warn(message),
      error: (message) => logger.error(message),
      securityEvent: (event, context, level) =>
        logger.securityEvent(event, context, level),
    },
  );

  app.setGlobalPrefix(API_PREFIX);

  const isProduction = env.NODE_ENV === 'production';
  const isCookieSecure =
    String(getEnv(config, 'COOKIE_SECURE')).toLowerCase() === 'true';

  // 1. Cookies — secret is mandatory and must be strong
  const cookieSecret = config.getOrThrow<string>('COOKIE_SECRET');
  if (cookieSecret.length < 32) {
    throw new Error('COOKIE_SECRET must be at least 32 characters');
  }

  await app.register(fastifyCookie, { secret: cookieSecret });

  // 1b. Request Context (nestjs-cls) — runs after fastifyCookie and before all APP_GUARDs
  const fastifyInstance = app.getHttpAdapter().getInstance();
  installRequestContextHook(fastifyInstance, app.get(RequestContextService));

  // 2. Helmet — strict CSP for a JSON-only API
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
      isProduction && isCookieSecure
        ? { maxAge: 63072000, includeSubDomains: true, preload: false }
        : false,
    ieNoOpen: true,
    noSniff: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });

  // 3. Default no-store for API responses (unless a handler sets its own Cache-Control)
  installAuthNoStoreHook(fastifyInstance);

  if (env.SWAGGER_ENABLED) {
    setupSwagger(app, {
      appName: env.APP_NAME,
      appUrl: env.APP_URL,
      refreshCookieName: env.COOKIE_NAME,
    });
  }

  // 4. CORS — whitelist only, never '*' with credentials
  const rawOrigins = getEnv(config, 'CORS_ORIGINS');
  const corsOrigins = rawOrigins
    ? rawOrigins
        .split(',')
        .map((o: string) => o.trim())
        .filter(Boolean)
    : false;

  if (isProduction && !corsOrigins) {
    logger.warn('CORS_ORIGINS is empty: all cross-origin requests are blocked');
  }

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
    ],
    exposedHeaders: [
      'X-Request-Id',
      'Content-Language',
      'Retry-After',
      'WWW-Authenticate',
    ],
    maxAge: 600,
  });

  // 5. Shutdown & binding
  app.enableShutdownHooks();

  const port = config.get<number>('PORT', 3000);
  const host = config.get<string>('HOST', 'localhost');
  const appUrl = config.get<string>('APP_URL');

  await app.listen(port, host);
  logger.log(`Application listening on ${appUrl}/${API_PREFIX} (bound to ${host}:${port})`);
  if (env.SWAGGER_ENABLED) {
    logger.log(
      `Swagger UI available at ${appUrl}/${API_PREFIX}/${SWAGGER_UI_PATH} (OpenAPI JSON: ${appUrl}/${API_PREFIX}/${SWAGGER_JSON_PATH})`,
    );
  }
}

await bootstrap();
