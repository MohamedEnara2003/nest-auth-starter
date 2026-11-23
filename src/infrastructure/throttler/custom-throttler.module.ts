import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ThrottlerModule,
  minutes,
  seconds,
  type ThrottlerGetTrackerFunction,
  type ThrottlerOptions,
} from '@nestjs/throttler';
import { createHash } from 'node:crypto';
import { RedisModule } from '@infrastructure/redis/redis.module.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';

import { RedisThrottlerStorage } from './storage/redis-throttler.storage.js';
import { CustomThrottlerGuard } from '@common/guards/custom-throttler.guard.js';

const ipTracker: ThrottlerGetTrackerFunction = (request) =>
  `ip:${String(request.ip ?? 'unknown')}`;

/**
 * Buckets by a hash of the normalized request email, never the raw address.
 * Requests without an email fall back to the IP bucket.
 */
const identifierTracker: ThrottlerGetTrackerFunction = (request) => {
  const body = request.body as { email?: unknown } | undefined;
  const email =
    typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email) return `ip:${String(request.ip ?? 'unknown')}`;
  const digest = createHash('sha256').update(email).digest('hex');
  return `identifier:${digest}`;
};

const challengeIdentifierTracker: ThrottlerGetTrackerFunction = (
  request,
  context,
) => {
  const body = request.body as { challengeId?: unknown } | undefined;
  const challengeId =
    typeof body?.challengeId === 'string' ? body.challengeId.trim() : '';
  if (!challengeId) return ipTracker(request, context);
  const digest = createHash('sha256').update(challengeId).digest('hex');
  return `challenge:${digest}`;
};

const resetTokenIdentifierTracker: ThrottlerGetTrackerFunction = (
  request,
  context,
) => {
  const body = request.body as { token?: unknown } | undefined;
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  if (!token) return ipTracker(request, context);
  const digest = createHash('sha256').update(token).digest('hex');
  return `reset-token:${digest}`;
};

const userIdentifierTracker: ThrottlerGetTrackerFunction = (request) => {
  const userId = request.user?.userId?.trim();
  if (!userId) {
    throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
  }
  const digest = createHash('sha256').update(userId).digest('hex');
  return `user:${digest}`;
};

export function buildThrottlers(config: ConfigService): ThrottlerOptions[] {
  const named = (
    name: string,
    limitKey: string,
    ttlKey: string,
    getTracker: ThrottlerGetTrackerFunction,
  ): ThrottlerOptions => ({
    name,
    limit: config.getOrThrow<number>(limitKey),
    ttl: seconds(config.getOrThrow<number>(ttlKey)),
    getTracker,
  });

  return [
    {
      name: 'short',
      ttl: seconds(config.getOrThrow<number>('THROTTLE_SHORT_TTL_SECONDS')),
      limit: config.getOrThrow<number>('THROTTLE_SHORT_LIMIT'),
      blockDuration: seconds(30),
    },
    {
      // Standard API protection: max 100 requests per minute
      name: 'default',
      ttl: seconds(config.getOrThrow<number>('THROTTLE_DEFAULT_TTL_SECONDS')),
      limit: config.getOrThrow<number>('THROTTLE_DEFAULT_LIMIT'),
      blockDuration: minutes(1),
    },
    named(
      'authSignupIp',
      'AUTH_SIGNUP_IP_LIMIT',
      'AUTH_SIGNUP_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authSignupIdentifier',
      'AUTH_SIGNUP_IDENTIFIER_LIMIT',
      'AUTH_SIGNUP_IDENTIFIER_TTL_SECONDS',
      identifierTracker,
    ),
    named(
      'authOtpIp',
      'AUTH_OTP_IP_LIMIT',
      'AUTH_OTP_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authOtpIdentifier',
      'AUTH_OTP_IDENTIFIER_LIMIT',
      'AUTH_OTP_IDENTIFIER_TTL_SECONDS',
      identifierTracker,
    ),
    named(
      'authOtpVerifyIp',
      'AUTH_OTP_VERIFY_IP_LIMIT',
      'AUTH_OTP_VERIFY_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authOtpVerifyIdentifier',
      'AUTH_OTP_VERIFY_IDENTIFIER_LIMIT',
      'AUTH_OTP_VERIFY_IDENTIFIER_TTL_SECONDS',
      identifierTracker,
    ),
    named(
      'authChallengeIdentifier',
      'AUTH_CHALLENGE_IDENTIFIER_LIMIT',
      'AUTH_CHALLENGE_IDENTIFIER_TTL_SECONDS',
      challengeIdentifierTracker,
    ),
    named(
      'authPasswordResetIp',
      'AUTH_PASSWORD_RESET_IP_LIMIT',
      'AUTH_PASSWORD_RESET_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authPasswordResetIdentifier',
      'AUTH_PASSWORD_RESET_IDENTIFIER_LIMIT',
      'AUTH_PASSWORD_RESET_IDENTIFIER_TTL_SECONDS',
      identifierTracker,
    ),
    named(
      'authResetTokenIdentifier',
      'AUTH_RESET_TOKEN_IDENTIFIER_LIMIT',
      'AUTH_RESET_TOKEN_IDENTIFIER_TTL_SECONDS',
      resetTokenIdentifierTracker,
    ),
    named(
      'authPasswordChangeIp',
      'AUTH_PASSWORD_CHANGE_IP_LIMIT',
      'AUTH_PASSWORD_CHANGE_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authUserIp',
      'AUTH_USER_IP_LIMIT',
      'AUTH_USER_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authUserIdentifier',
      'AUTH_USER_IDENTIFIER_LIMIT',
      'AUTH_USER_IDENTIFIER_TTL_SECONDS',
      userIdentifierTracker,
    ),
    named(
      'authSensitiveIp',
      'AUTH_SENSITIVE_IP_LIMIT',
      'AUTH_SENSITIVE_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authSensitiveIdentifier',
      'AUTH_SENSITIVE_IDENTIFIER_LIMIT',
      'AUTH_SENSITIVE_IDENTIFIER_TTL_SECONDS',
      userIdentifierTracker,
    ),
    named(
      'authLoginIp',
      'AUTH_LOGIN_IP_LIMIT',
      'AUTH_LOGIN_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authLoginIdentifier',
      'AUTH_LOGIN_IDENTIFIER_LIMIT',
      'AUTH_LOGIN_IDENTIFIER_TTL_SECONDS',
      identifierTracker,
    ),
    named(
      'authRefreshIp',
      'AUTH_REFRESH_IP_LIMIT',
      'AUTH_REFRESH_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authSessionsIp',
      'AUTH_SESSIONS_IP_LIMIT',
      'AUTH_SESSIONS_IP_TTL_SECONDS',
      ipTracker,
    ),
    named(
      'authOAuthIp',
      'AUTH_OAUTH_IP_LIMIT',
      'AUTH_OAUTH_IP_TTL_SECONDS',
      ipTracker,
    ),
  ];
}

@Global()
@Module({
  imports: [
    RedisModule,
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, RedisThrottlerStorage],
      useFactory: (config: ConfigService, storage: RedisThrottlerStorage) => ({
        throttlers: buildThrottlers(config),
        storage,
      }),
    }),
  ],
  providers: [RedisThrottlerStorage, CustomThrottlerGuard],
  exports: [ThrottlerModule, RedisThrottlerStorage, CustomThrottlerGuard],
})
export class CustomThrottlerModule {}
