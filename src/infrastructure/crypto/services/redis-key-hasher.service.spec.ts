import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '@config/env.schema.js';
import { HashPurpose } from '../types/hashed-data.types.js';
import { PepperService } from './pepper.service.js';
import { RedisKeyHasherService } from './redis-key-hasher.service.js';

const REDIS_KEY_SECRET = 'redis-key-secret-0123456789-abcdefghij';

function createConfig(
  values: Record<string, unknown>,
): ConfigService<EnvConfig, true> {
  return {
    get: (key: string) => values[key],
    getOrThrow: (key: string) => {
      if (!(key in values)) throw new Error(`missing ${key}`);
      return values[key];
    },
  } as unknown as ConfigService<EnvConfig, true>;
}

describe('RedisKeyHasherService', () => {
  it('produces deterministic, domain-separated hex digests', () => {
    const hasher = new RedisKeyHasherService(
      createConfig({ REDIS_KEY_SECRET }),
    );

    const first = hasher.digest(HashPurpose.OTP, 'user@example.test');
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(hasher.digest(HashPurpose.OTP, 'user@example.test')).toBe(first);
    expect(hasher.digest(HashPurpose.LOGIN_IDENTIFIER, 'user@example.test')).not.toBe(first);
  });

  it('keeps Redis digests stable when HMAC_PEPPER_CURRENT rotates', () => {
    const peppers = {
      1: 'pepper-one-0123456789-0123456789-abcdef',
      2: 'pepper-two-0123456789-0123456789-abcdef',
    };
    const beforeConfig = createConfig({
      REDIS_KEY_SECRET,
      HMAC_PEPPERS: peppers,
      HMAC_PEPPER_CURRENT: 1,
    });
    const afterConfig = createConfig({
      REDIS_KEY_SECRET,
      HMAC_PEPPERS: peppers,
      HMAC_PEPPER_CURRENT: 2,
    });

    const before = new RedisKeyHasherService(beforeConfig);
    const after = new RedisKeyHasherService(afterConfig);
    for (const purpose of [
      HashPurpose.OTP,
      HashPurpose.SIGNUP_TOKEN,
      HashPurpose.LOGIN_IDENTIFIER,
      HashPurpose.LOGIN_CHALLENGE,
      HashPurpose.OAUTH_STATE,
      HashPurpose.OAUTH_HANDOFF,
      HashPurpose.EMAIL_CHANGE,
      HashPurpose.TOTP_STATE,
      HashPurpose.STEP_UP_STATE,
    ]) {
      expect(after.digest(purpose, 'subject')).toBe(
        before.digest(purpose, 'subject'),
      );
    }

    // The versioned pepper digest changes on rotation, proving the Redis
    // key space is decoupled from HMAC_PEPPER_CURRENT.
    expect(
      new PepperService(afterConfig).hash(HashPurpose.OTP, 'subject').hash,
    ).not.toEqual(
      new PepperService(beforeConfig).hash(HashPurpose.OTP, 'subject').hash,
    );
  });
});
