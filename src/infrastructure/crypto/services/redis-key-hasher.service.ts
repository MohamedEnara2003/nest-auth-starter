import type { EnvConfig } from '@config/env.schema.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import type { HashPurpose } from '../types/hashed-data.types.js';

const HMAC_ALGORITHM = 'sha256';

/**
 * Derives Redis key identifiers and ephemeral lookup digests from the
 * dedicated, non-rotating `REDIS_KEY_SECRET`.
 *
 * Keeping these digests independent of `HMAC_PEPPERS` means a routine
 * `HMAC_PEPPER_CURRENT` rotation cannot reset active Redis lockouts or
 * invalidate in-flight OTPs, signup tokens, login challenges, or OAuth state.
 * Values persisted in PostgreSQL must keep using the versioned
 * `PepperService` instead.
 */
@Injectable()
export class RedisKeyHasherService {
  private readonly secret: Buffer;

  constructor(config: ConfigService<EnvConfig, true>) {
    this.secret = Buffer.from(
      config.getOrThrow('REDIS_KEY_SECRET', { infer: true }),
      'utf8',
    );
  }

  /** Domain-separated HMAC-SHA256 digest encoded as lowercase hex. */
  digest(purpose: HashPurpose, value: string): string {
    return createHmac(HMAC_ALGORITHM, this.secret)
      .update(purpose)
      .update(':')
      .update(value)
      .digest('hex');
  }
}
