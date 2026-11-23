export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

export const REDIS_PREFIXES = {
  CACHE: 'cache',
  THROTTLER: 'throttler',
  AUTH: 'auth',
  OTP: 'otp',
  LOGIN_ATTEMPT: 'login-attempt',
  SIGNUP_TOKEN: 'signup-token',
  SIGNUP_CLAIM: 'signup-claim',
  LOCK: 'lock',
  QUEUE: 'queue',
} as const;

export type RedisPrefix =
  (typeof REDIS_PREFIXES)[keyof typeof REDIS_PREFIXES];

export {
  DEFAULT_CACHE_JITTER_SECONDS,
  DEFAULT_CACHE_TTL_SECONDS,
  DEFAULT_CACHE_TTL_SECONDS as DEFAULT_TTL,
} from './cache.constants.js';

export function buildRedisKey(
  namespace: RedisPrefix,
  ...segments: readonly string[]
): string {
  const normalized = segments.map((segment) => segment.trim());
  if (normalized.some((segment) => segment.length === 0)) {
    throw new Error('Redis key segments must not be empty');
  }
  if (
    normalized.some(
      (segment) =>
        segment.includes(':') &&
        !/^\{[^{}:\s]+\}:[^:\s]+$/.test(segment),
    )
  ) {
    throw new Error('Redis key segments must not contain colons');
  }
  return [namespace, ...normalized].join(':');
}
