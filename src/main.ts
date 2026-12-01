import {
  getPreStartThreadpoolSize,
  getRawEnvironment,
} from './config/load-env.js';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import {
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { AppLogger } from './common/logger/logger.service.js';
import { API_PREFIX } from './common/constants/api.constants.js';
import { warnIfInsecureInternalNetwork } from './config/checks/insecure-network-warning.js';
import { validateEnv } from './config/env.schema.js';
import { configureGeo } from './common/helpers/geo.helper.js';
import { warnIfInsufficientThreadpoolSize } from './config/checks/threadpool-warning.js';
import {
  warnIfProductionProxyTrustUnset,
} from './config/fastify-trust-proxy.js';
import { configureApp, createFastifyAdapter, logSwaggerUrls } from './app.bootstrap.js';

async function bootstrap(): Promise<void> {
  const env = validateEnv(getRawEnvironment());
  configureGeo({
    enabled: env.GEOIP_ENABLED,
    mockIp: env.DEV_MOCK_GEO_IP,
    allowMock: env.NODE_ENV !== 'production',
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    createFastifyAdapter(env),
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

  if (env.NODE_ENV === 'production' && !env.CORS_ORIGINS) {
    logger.warn(
      'CORS_ORIGINS is empty: only APP_URL is permitted as a cross-origin origin',
    );
  }
  await configureApp(app, env);

  // 5. Shutdown & binding
  app.enableShutdownHooks();

  const port = config.get<number>('PORT', 3000);
  const host = config.get<string>('HOST', 'localhost');
  const appUrl = config.get<string>('APP_URL');

  await app.listen(port, host);
  logger.log(`Application listening on ${appUrl}/${API_PREFIX} (bound to ${host}:${port})`);
  logSwaggerUrls(env, (message) => logger.log(message));
}

await bootstrap();
