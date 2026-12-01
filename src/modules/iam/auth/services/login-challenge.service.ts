import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '@config/env.schema.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { PENDING_STATE_SCRIPTS } from '@infrastructure/redis/lua/pending-state.scripts.js';
import { randomBytes, randomUUID } from 'node:crypto';
import type {
  ClaimedLoginChallenge,
  CreatedLoginChallenge,
  LoginChallengeState,
} from '../interfaces/login-challenge.interface.js';

@Injectable()
export class LoginChallengeService {
  constructor(
    private readonly cache: CacheService,
    private readonly redisKeyHasher: RedisKeyHasherService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async create(
    userId: string,
    userAgentHash: string,
  ): Promise<CreatedLoginChallenge> {
    const issuedAt = new Date();
    const expiresAt = new Date(
      issuedAt.getTime() + this.expirationTime * 1000,
    );
    const challengeId = randomBytes(32).toString('base64url');

    await this.cache.set(
      this.stateKey(challengeId),
      { userId, userAgentHash, issuedAt: issuedAt.toISOString() },
      {
        namespace: REDIS_PREFIXES.AUTH,
        ttlSeconds: this.expirationTime,
        jitterSeconds: 0,
      },
    );

    return { challengeId, expiresAt };
  }

  async claim(challengeId: string): Promise<ClaimedLoginChallenge | null> {
    const claimId = randomUUID();
    const [stateKey, claimKey] = this.keys(challengeId);
    const claimed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.claim,
      [stateKey, claimKey],
      [claimId],
    );
    if (claimed !== 1) return null;

    let state: LoginChallengeState | null;
    try {
      state = await this.cache.get<LoginChallengeState>(
        this.stateKey(challengeId),
        REDIS_PREFIXES.AUTH,
      );
    } catch (error) {
      await this.release(challengeId, claimId);
      throw error;
    }

    if (state === null) {
      await this.release(challengeId, claimId);
      return null;
    }
    if (!this.isValidState(state)) {
      await this.release(challengeId, claimId);
      throw new Error('Stored login challenge state is invalid');
    }
    return { claimId, state };
  }

  async release(challengeId: string, claimId: string): Promise<void> {
    const [, claimKey] = this.keys(challengeId);
    await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.release,
      [claimKey],
      [claimId],
    );
  }

  async consume(challengeId: string, claimId: string): Promise<boolean> {
    const [stateKey, claimKey] = this.keys(challengeId);
    const consumed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.consume,
      [stateKey, claimKey],
      [claimId],
    );
    return consumed === 1;
  }

  async discard(challengeId: string): Promise<void> {
    const [stateKey, claimKey] = this.keySegments(challengeId);
    await this.cache.del(stateKey, REDIS_PREFIXES.AUTH);
    await this.cache.del(claimKey, REDIS_PREFIXES.AUTH);
  }

  private keys(challengeId: string): [string, string] {
    const [stateKey, claimKey] = this.keySegments(challengeId);
    return [
      this.cache.buildKey(stateKey, REDIS_PREFIXES.AUTH),
      this.cache.buildKey(claimKey, REDIS_PREFIXES.AUTH),
    ];
  }

  private keySegments(challengeId: string): [string, string] {
    const digest = this.redisKeyHasher.digest(
      HashPurpose.LOGIN_CHALLENGE,
      challengeId,
    );
    return [
      `{${digest}}:login-challenge-state`,
      `{${digest}}:login-challenge-claim`,
    ];
  }

  private stateKey(challengeId: string): string {
    return this.keySegments(challengeId)[0];
  }

  private isValidState(value: unknown): value is LoginChallengeState {
    if (typeof value !== 'object' || value === null) return false;
    const state = value as Partial<LoginChallengeState>;
    return (
      typeof state.userId === 'string' &&
      typeof state.userAgentHash === 'string' &&
      typeof state.issuedAt === 'string' &&
      Number.isFinite(Date.parse(state.issuedAt))
    );
  }

  private get expirationTime(): number {
    return this.config.getOrThrow('OTP_EXPIRATION_TIME', { infer: true });
  }
}
