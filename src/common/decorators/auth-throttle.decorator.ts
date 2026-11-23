import { SetMetadata, applyDecorators } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';

export const AUTH_THROTTLE_KEY = 'auth_throttle_names';

const THROTTLER_NAMES = [
  'short',
  'default',
  'authSignupIp',
  'authSignupIdentifier',
  'authOtpIp',
  'authOtpIdentifier',
  'authOtpVerifyIp',
  'authOtpVerifyIdentifier',
  'authChallengeIdentifier',
  'authPasswordResetIp',
  'authPasswordResetIdentifier',
  'authResetTokenIdentifier',
  'authPasswordChangeIp',
  'authUserIp',
  'authUserIdentifier',
  'authSensitiveIp',
  'authSensitiveIdentifier',
  'authLoginIp',
  'authLoginIdentifier',
  'authRefreshIp',
  'authSessionsIp',
] as const;

/**
 * Applies named throttlers whose limits/ttl/trackers are configured centrally.
 * Empty route options fall back to the named throttler defaults.
 */
export const AuthThrottle = (...names: string[]) =>
  applyDecorators(
    SetMetadata(AUTH_THROTTLE_KEY, names),
    Throttle(
      Object.fromEntries(names.map((name) => [name, {}])) as Parameters<
        typeof Throttle
      >[0],
    ),
    SkipThrottle(
      Object.fromEntries(
        THROTTLER_NAMES.map((name) => [name, !names.includes(name)]),
      ) as Record<(typeof THROTTLER_NAMES)[number], boolean>,
    ),
  );
