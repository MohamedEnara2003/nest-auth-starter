import { Module } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { validateEnv } from './env.schema.js';
import { getNodeEnvironment } from './load-env.js';

// `.env.<NODE_ENV>` takes precedence; `.env` fills the gaps. @nestjs/config lets the
// first file win, so the environment-specific file is listed first on purpose.
const nodeEnv = getNodeEnvironment();

@Module({
  imports: [
    NestConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [`.env.${nodeEnv}`, '.env'],
      validate: validateEnv,
      cache: true,
      expandVariables: true,
    }),
  ],
})
export class ConfigModule {}
