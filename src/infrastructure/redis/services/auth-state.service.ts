import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '@infrastructure/redis/constants/redis.constants.js';
import { JWT_ACCESS_TTL_SECONDS } from '@infrastructure/jwt/jwt.constants.js';
import { RedisUnavailableError } from '../redis.errors.js';

const REVOCATION_FENCE_TTL_SECONDS = JWT_ACCESS_TTL_SECONDS + 60;

const SET_ACTIVE_JTI_UNLESS_REVOKED = `
  if redis.call('EXISTS', KEYS[2]) == 1 then
    return 0
  end
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
  return 1
`;

export interface AuthStateSnapshot {
  activeJti: string | null;
  revoked: boolean;
}

export class AuthStateRedisError extends RedisUnavailableError {
  constructor(operation: string, cause: unknown) {
    super(`auth-state ${operation}`, cause);
    this.name = 'AuthStateRedisError';
  }
}

export class AuthStateTokenExpiredError extends Error {
  constructor() {
    super('Cannot store an expired access token');
    this.name = 'AuthStateTokenExpiredError';
  }
}

@Injectable()
export class AuthStateService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async setActiveJtiUnlessRevoked(
    sid: string,
    jti: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
      throw new AuthStateTokenExpiredError();
    }
    try {
      const result = await this.redis.eval(
        SET_ACTIVE_JTI_UNLESS_REVOKED,
        2,
        this.activeKey(sid),
        this.revokedKey(sid),
        jti,
        Math.floor(ttlSeconds),
      );
      return result === 1;
    } catch (error) {
      throw new AuthStateRedisError('write', error);
    }
  }

  async markRevoked(
    sid: string,
    ttlSeconds = REVOCATION_FENCE_TTL_SECONDS,
  ): Promise<void> {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
      throw new RangeError('Revocation fence TTL must be a positive integer');
    }
    try {
      await this.redis.set(this.revokedKey(sid), '1', 'EX', ttlSeconds);
    } catch (error) {
      throw new AuthStateRedisError('revocation-fence write', error);
    }
  }

  async getSnapshot(sid: string): Promise<AuthStateSnapshot> {
    try {
      const [activeJti, revoked] = await this.redis.mget(
        this.activeKey(sid),
        this.revokedKey(sid),
      );
      return { activeJti, revoked: revoked !== null };
    } catch (error) {
      throw new AuthStateRedisError('read', error);
    }
  }

  async getActiveJti(sid: string): Promise<string | null> {
    try {
      return await this.redis.get(this.activeKey(sid));
    } catch (error) {
      throw new AuthStateRedisError('read', error);
    }
  }

  async deleteActive(sid: string): Promise<void> {
    try {
      await this.redis.del(this.activeKey(sid));
    } catch (error) {
      throw new AuthStateRedisError('delete', error);
    }
  }

  private activeKey(sid: string): string {
    return `auth:at:{${this.validateSid(sid)}}`;
  }

  private revokedKey(sid: string): string {
    return `auth:revoked:{${this.validateSid(sid)}}`;
  }

  private validateSid(sid: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(sid)) {
      throw new TypeError('Session id is not a valid Redis key segment');
    }
    return sid;
  }
}
