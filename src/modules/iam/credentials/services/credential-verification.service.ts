import { RequestContextService } from '@common/context/request-context.service.js';
import {
  SECURITY_EVENTS,
  type StepUpFlow,
  type StepUpLockedEvent,
  type StepUpVerificationFailedEvent,
} from '@common/events/security.events.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { loadLuaScript } from '@infrastructure/redis/lua/lua-script.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { Injectable, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { UserCredentialEntity } from '../entities/user-credential.entity.js';
import { UserCredentialRepository } from '../repositories/user-credential.repository.js';

const RECORD_FAILURE = loadLuaScript(
  '../lua/step-up-attempt.lua',
  import.meta.dirname,
);
const LOCK_TTL = loadLuaScript('lock-ttl.lua');
const RESET_ATTEMPT = loadLuaScript('reset-attempt.lua');

const STEP_UP_MAX_FAILED_ATTEMPTS = 5;
const STEP_UP_LOCK_SECONDS = 900;

const enum AttemptStatus {
  LOCKED = 0,
  COUNTED = 1,
  NEWLY_LOCKED = 2,
}

interface StepUpKeys {
  failures: string;
  lock: string;
}

@Injectable()
export class CredentialVerificationService {
  constructor(
    private readonly credentials: UserCredentialRepository,
    private readonly hashing: HashingService,
    private readonly cache: CacheService,
    private readonly redisKeyHasher: RedisKeyHasherService,
    @Optional() private readonly requestContext?: RequestContextService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async verifyPassword(
    userId: string,
    password: string,
    flow: StepUpFlow = 'step_up',
  ): Promise<UserCredentialEntity | null> {
    const keys = this.attemptKeys(userId);
    await this.assertNotLocked(keys);

    const credential = await this.credentials.findByUserId(userId);
    const valid = credential
      ? (await this.hashing.verifyCredential(password, credential)).valid
      : false;

    if (!credential || !valid) {
      await this.recordFailure(keys, userId, flow);
      return null;
    }

    await this.cache.runScript(RESET_ATTEMPT, [keys.failures, keys.lock]);
    return credential;
  }

  private async assertNotLocked(
    keys: StepUpKeys,
  ): Promise<void> {
    const lockRemainingMs = await this.cache.runScript<number>(LOCK_TTL, [
      keys.lock,
    ]);
    if (lockRemainingMs > 0) {
      throw AppException.tooManyRequests(
        ErrorCode.RATE_LIMITED,
        'error.otp.locked',
        lockRemainingMs,
      );
    }
  }

  private async recordFailure(
    keys: StepUpKeys,
    userId: string,
    flow: StepUpFlow,
  ): Promise<void> {
    const [status, lockRemainingMs] = await this.cache.runScript<
      [number, number]
    >(RECORD_FAILURE, [keys.failures, keys.lock], [
      STEP_UP_MAX_FAILED_ATTEMPTS,
      STEP_UP_LOCK_SECONDS,
    ]);

    const context = this.requestContext?.get();
    const occurredAt = new Date();

    this.eventEmitter?.emit(SECURITY_EVENTS.STEP_UP_VERIFICATION_FAILED, {
      userId,
      flow,
      occurredAt,
      context,
    } satisfies StepUpVerificationFailedEvent);

    if (status === AttemptStatus.NEWLY_LOCKED) {
      const lockSeconds = Math.max(1, Math.ceil(lockRemainingMs / 1000));
      this.eventEmitter?.emit(SECURITY_EVENTS.STEP_UP_LOCKED, {
        userId,
        flow,
        lockSeconds,
        occurredAt,
        context,
      } satisfies StepUpLockedEvent);
    }

    if (status === AttemptStatus.LOCKED) {
      throw AppException.tooManyRequests(
        ErrorCode.RATE_LIMITED,
        'error.otp.locked',
        lockRemainingMs,
      );
    }
  }

  private attemptKeys(userId: string): StepUpKeys {
    const digest = this.redisKeyHasher.digest(
      HashPurpose.STEP_UP_STATE,
      userId,
    );
    return {
      failures: this.cache.buildKey(
        `{${digest}}:step-up-failures`,
        REDIS_PREFIXES.AUTH,
      ),
      lock: this.cache.buildKey(
        `{${digest}}:step-up-lock`,
        REDIS_PREFIXES.AUTH,
      ),
    };
  }
}
