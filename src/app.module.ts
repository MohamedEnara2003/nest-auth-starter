import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ConfigModule } from './config/config.module.js';
import { CommonModule } from './common/common.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { HealthModule } from '@modules/health/health.module.js';
import { IamModule } from '@modules/iam/iam.module.js';
import { CustomThrottlerModule } from '@infrastructure/throttler/custom-throttler.module.js';
import { RedisModule } from '@infrastructure/redis/redis.module.js';
import { CookieModule } from '@infrastructure/cookies/cookie.module.js';
import { CustomJwtModule } from '@infrastructure/jwt/custom-jwt.module.js';
import { QueueModule } from '@infrastructure/queue/queue.module.js';
import { CookieCsrfGuard } from '@modules/iam/auth/guards/cookie-csrf.guard.js';
import { AccessTokenGuard } from '@modules/iam/auth/guards/access-token.guard.js';
import { CustomThrottlerGuard } from '@common/guards/custom-throttler.guard.js';


@Module({
  imports: [

    // Env Config Module 
    ConfigModule,
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),

    // Common
    CommonModule,

    // Infrastructure
    DatabaseModule,
    RedisModule,
    CustomThrottlerModule,
    CookieModule,
    CustomJwtModule,
    QueueModule,

    // Business Modules
    IamModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useExisting: CookieCsrfGuard },
    { provide: APP_GUARD, useExisting: AccessTokenGuard },
    { provide: APP_GUARD, useExisting: CustomThrottlerGuard },
  ],
})
export class AppModule {}