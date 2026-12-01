import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '@config/env.schema.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { loadLuaScript } from '@infrastructure/redis/lua/lua-script.js';
import type { LoginAttemptResult } from '../interfaces/login-attempt.interface.js';

const RECORD_FAILURE = loadLuaScript(
  '../lua/login-attempt.lua',
  import.meta.dirname,
);
const RESET_ATTEMPT = loadLuaScript('reset-attempt.lua');
const LOCK_TTL = loadLuaScript('lock-ttl.lua');

/** Lock level state outlives individual locks so backoff can escalate. */
const LOCK_LEVEL_TTL_SECONDS = 24 * 60 * 60;

const enum AttemptStatus {
  LOCKED = 0,
  COUNTED = 1,
  NEWLY_LOCKED = 2,
}

/**
 * Per-identifier failed-login state. Keys contain a peppered digest of the
 * normalized email, never the address itself.
 *
 * Trade-off: an attacker who knows the address can keep the real owner locked
 * out. The duration is therefore capped by LOGIN_LOCK_MAX_SECONDS, and even a
 * correct password cannot bypass an active lock; the owner waits out the
 * capped window instead of being locked out indefinitely.
 */
@Injectable()
export class LoginAttemptService {
  constructor(
    private readonly cache: CacheService,
    private readonly redisKeyHasher: RedisKeyHasherService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async isLocked(normalizedEmail: string): Promise<LoginAttemptResult> {
    const keys = this.keys(normalizedEmail);
    const lockRemainingMs = await this.cache.runScript<number>(LOCK_TTL, [
      keys.lock,
    ]);
    return {
      locked: lockRemainingMs > 0,
      lockRemainingMs: Math.max(0, lockRemainingMs),
      failures: 0,
    };
  }

  async recordFailure(normalizedEmail: string): Promise<LoginAttemptResult> {
    const keys = this.keys(normalizedEmail);
    const [status, value] = await this.cache.runScript<[number, number]>(
      RECORD_FAILURE,
      [keys.failures, keys.lock, keys.level],
      [
        this.threshold,
        this.windowSeconds * 1000,
        this.baseLockSeconds,
        this.maxLockSeconds,
        LOCK_LEVEL_TTL_SECONDS,
      ],
    );

    const locked =
      status === AttemptStatus.LOCKED || status === AttemptStatus.NEWLY_LOCKED;
    return {
      locked,
      lockRemainingMs: locked ? value : 0,
      failures: locked ? this.threshold : value,
    };
  }

  async reset(normalizedEmail: string): Promise<void> {
    const keys = this.keys(normalizedEmail);
    await this.cache.runScript(RESET_ATTEMPT, [keys.failures, keys.lock]);
  }

  private keys(normalizedEmail: string) {
    const id = this.redisKeyHasher.digest(
      HashPurpose.LOGIN_IDENTIFIER,
      normalizedEmail,
    );
    const build = (suffix: string) =>
      this.cache.buildKey(`{${id}}:${suffix}`, REDIS_PREFIXES.LOGIN_ATTEMPT);

    return {
      failures: build('failures'),
      lock: build('lock'),
      level: build('level'),
    };
  }

  private get threshold(): number {
    return this.config.getOrThrow('LOGIN_MAX_FAILED_ATTEMPTS', { infer: true });
  }

  private get windowSeconds(): number {
    return this.config.getOrThrow('LOGIN_FAILURE_WINDOW_SECONDS', {
      infer: true,
    });
  }

  private get baseLockSeconds(): number {
    return this.config.getOrThrow('LOGIN_LOCK_BASE_SECONDS', { infer: true });
  }

  private get maxLockSeconds(): number {
    return this.config.getOrThrow('LOGIN_LOCK_MAX_SECONDS', { infer: true });
  }
}