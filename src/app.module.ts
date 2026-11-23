import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { createObserveModule } from '@nestjs/observe';
import { ConfigModule } from './config/config.module.js';
import { CommonModule } from './common/common.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { AuditModule } from '@modules/audit/audit.module.js';
import { AdminModule } from '@modules/admin/admin.module.js';
import { UsersModule } from '@modules/users/users.module.js';
import { AuthModule } from '@modules/auth/auth.module.js';
import { OtpModule } from '@modules/otp/otp.module.js';
import { HealthModule } from '@modules/health/health.module.js';
import { SessionsModule } from '@modules/sessions/sessions.module.js';
import { CustomThrottlerModule } from '@infrastructure/throttler/custom-throttler.module.js';
import { RedisModule } from '@infrastructure/redis/redis.module.js';
import { CookieModule } from '@infrastructure/cookies/cookie.module.js';
import { CustomJwtModule } from '@infrastructure/jwt/custom-jwt.module.js';
import { QueueModule } from '@infrastructure/queue/queue.module.js';
import { CookieCsrfGuard } from '@modules/auth/guards/cookie-csrf.guard.js';
import { AccessTokenGuard } from '@modules/auth/guards/access-token.guard.js';
import { CustomThrottlerGuard } from '@common/guards/custom-throttler.guard.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();
    // ObserveModule.forRootAsync({
    //   inject: [ConfigService],
    //   useFactory: (config: ConfigService) => ({
    //     appKey: config.getOrThrow<string>('OBSERVE_APP_KEY'),
    //     appSecret: config.getOrThrow<string>('OBSERVE_APP_SECRET'),
    //     serviceId: 'nest-auth-starter',
    //   }),
  // }),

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
    AuditModule,
    AdminModule,
    HealthModule,
    UsersModule,
    AuthModule,
    OtpModule,
    SessionsModule,
  ],
  providers: [
    { provide: APP_GUARD, useExisting: CookieCsrfGuard },
    { provide: APP_GUARD, useExisting: AccessTokenGuard },
    { provide: APP_GUARD, useExisting: CustomThrottlerGuard },
  ],
})
export class AppModule {}