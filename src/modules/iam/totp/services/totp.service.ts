import { RequestContextService } from '@common/context/request-context.service.js';
import {
  SECURITY_EVENTS,
  type RecoveryCodeFailedEvent,
  type RecoveryCodeLockedEvent,
  type TotpLockedEvent,
  type TotpVerificationFailedEvent,
} from '@common/events/security.events.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { EnvConfig } from '@config/env.schema.js';
import { EncryptionService } from '@infrastructure/crypto/services/encryption.service.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { loadLuaScript } from '@infrastructure/redis/lua/lua-script.js';
import { PENDING_STATE_SCRIPTS } from '@infrastructure/redis/lua/pending-state.scripts.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomBytes, randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type {
  PendingEnrollmentClaim,
  PendingEnrollmentSecret,
  TotpSetupResult,
} from '../interfaces/totp.interface.js';
import { UserRecoveryCodeRepository } from '../repositories/user-recovery-code.repository.js';
import { UserTotpCredentialRepository } from '../repositories/user-totp-credential.repository.js';
import { TotpCryptoService } from './totp-crypto.service.js';

const RECORD_FAILURE = loadLuaScript(
  '../lua/totp-attempt.lua',
  import.meta.dirname,
);
const LOCK_TTL = loadLuaScript('lock-ttl.lua');
const RESET_ATTEMPT = loadLuaScript('reset-attempt.lua');

const RECOVERY_CODE_COUNT = 10;
const RECOVERY_CODE_ENTROPY_BYTES = 10;
const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const NORMALIZED_RECOVERY_PATTERN = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{16}$/;

const enum AttemptStatus {
  LOCKED = 0,
  COUNTED = 1,
  NEWLY_LOCKED = 2,
}

interface PendingSetupRedisState {
  encryptedSecretBase64: string;
  keyVersion: number;
  operationId: string;
  issuedAt: string;
}

interface AttemptKeys {
  failures: string;
  lock: string;
}

function encodeCrockford80Bits(bytes: Buffer): string {
  let bitBuffer = 0;
  let bitsLeft = 0;
  let output = '';
  for (const byte of bytes) {
    bitBuffer = (bitBuffer << 8) | byte;
    bitsLeft += 8;
    while (bitsLeft >= 5) {
      bitsLeft -= 5;
      output += CROCKFORD_ALPHABET[(bitBuffer >> bitsLeft) & 0x1f];
    }
  }
  return output;
}

function formatRecoveryCode(raw16: string): string {
  return `${raw16.slice(0, 4)}-${raw16.slice(4, 8)}-${raw16.slice(8, 12)}-${raw16.slice(12, 16)}`;
}

export function normalizeRecoveryCode(raw: string): string | null {
  const normalized = raw
    .replace(/[\s-]+/g, '')
    .toUpperCase()
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  return NORMALIZED_RECOVERY_PATTERN.test(normalized) ? normalized : null;
}

@Injectable()
export class TotpService {
  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly cache: CacheService,
    private readonly pepperService: PepperService,
    private readonly redisKeyHasher: RedisKeyHasherService,
    private readonly encryptionService: EncryptionService,
    private readonly totpCrypto: TotpCryptoService,
    private readonly totpCredentialRepo: UserTotpCredentialRepository,
    private readonly recoveryCodeRepo: UserRecoveryCodeRepository,
    private readonly logger: AppLogger,
    @Optional() private readonly transactionService?: TransactionService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly requestContext?: RequestContextService,
  ) {}

  async startEnrollment(
    userId: string,
    accountLabel: string,
  ): Promise<TotpSetupResult> {
    const secret = this.totpCrypto.generateSecret();
    const { ciphertext, keyVersion } = this.encryptionService.encrypt(
      secret,
      userId,
    );
    const [stateSegment, claimSegment] = this.enrollmentSegments(userId);
    const state: PendingSetupRedisState = {
      encryptedSecretBase64: ciphertext.toString('base64'),
      keyVersion,
      operationId: randomUUID(),
      issuedAt: new Date().toISOString(),
    };

    const ttlSeconds = this.setupTtlSeconds;
    await this.cache.set(stateSegment, state, {
      namespace: REDIS_PREFIXES.AUTH,
      ttlSeconds,
      jitterSeconds: 0,
    });
    await this.cache.del(claimSegment, REDIS_PREFIXES.AUTH);

    const otpauthUri = this.totpCrypto.buildOtpAuthUri(secret, accountLabel);
    const qrCodeDataUrl = await this.totpCrypto.generateQrCodeDataUrl(otpauthUri);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

    return { secret, otpauthUri, qrCodeDataUrl, expiresAt };
  }

  async claimPendingEnrollment(
    userId: string,
  ): Promise<PendingEnrollmentClaim | null> {
    const [stateSegment, claimSegment] = this.enrollmentSegments(userId);
    const stateKey = this.cache.buildKey(stateSegment, REDIS_PREFIXES.AUTH);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    const claimId = randomUUID();

    const claimed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.claim,
      [stateKey, claimKey],
      [claimId],
    );
    if (claimed !== 1) {
      return null;
    }

    const raw = await this.cache.get<PendingSetupRedisState>(
      stateSegment,
      REDIS_PREFIXES.AUTH,
    );
    if (!this.isValidPendingState(raw)) {
      await this.releasePendingEnrollment(userId, claimId);
      return null;
    }

    return {
      claimId,
      encryptedSecret: Buffer.from(raw.encryptedSecretBase64, 'base64'),
      keyVersion: raw.keyVersion,
      operationId: raw.operationId,
    };
  }

  async releasePendingEnrollment(
    userId: string,
    claimId: string,
  ): Promise<void> {
    const [, claimSegment] = this.enrollmentSegments(userId);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.release,
      [claimKey],
      [claimId],
    );
  }

  async consumePendingEnrollment(
    userId: string,
    claimId: string,
  ): Promise<boolean> {
    const [stateSegment, claimSegment] = this.enrollmentSegments(userId);
    const stateKey = this.cache.buildKey(stateSegment, REDIS_PREFIXES.AUTH);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    const consumed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.consume,
      [stateKey, claimKey],
      [claimId],
    );
    return consumed === 1;
  }

  async verifyPendingCode(
    userId: string,
    pending: PendingEnrollmentSecret,
    code: string,
  ): Promise<number> {
    const keys = this.totpAttemptKeys(userId);
    await this.assertNotLocked(keys, {
      kind: 'totp',
      userId,
      lockSeconds: this.totpLockSeconds,
    });

    const secret = this.encryptionService
      .decrypt(pending.encryptedSecret, pending.keyVersion, userId)
      .toString('utf8');
    const matchedStep = this.totpCrypto.verifyCode(secret, code);
    if (matchedStep === null) {
      throw await this.recordFailureException(
        keys,
        this.totpMaxFailedAttempts,
        this.totpLockSeconds,
        { kind: 'totp', userId, scope: 'setup' },
      );
    }

    await this.resetAttempts(keys);
    return matchedStep;
  }

  async persistEnrollment(
    userId: string,
    pending: PendingEnrollmentSecret,
    matchedStep: number,
    entityManager: EntityManager,
  ): Promise<string[]> {
    let encryptedSecret = pending.encryptedSecret;
    let keyVersion = pending.keyVersion;

    if (this.encryptionService.needsReencryption(keyVersion)) {
      const plaintextSecret = this.encryptionService.decrypt(
        pending.encryptedSecret,
        pending.keyVersion,
        userId,
      );
      const reencrypted = this.encryptionService.encrypt(
        plaintextSecret,
        userId,
      );
      encryptedSecret = reencrypted.ciphertext;
      keyVersion = reencrypted.keyVersion;
    }

    await this.totpCredentialRepo.insertForUser(
      {
        userId,
        encryptedSecret,
        keyVersion,
        lastUsedStep: matchedStep,
      },
      entityManager,
    );

    return this.regenerateRecoveryCodes(userId, entityManager);
  }

  hasActiveCredential(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<boolean> {
    return this.totpCredentialRepo.existsForUser(userId, entityManager);
  }

  async verifyUserTotp(
    userId: string,
    code: string,
    entityManager: EntityManager,
  ): Promise<void> {
    const keys = this.totpAttemptKeys(userId);
    await this.assertNotLocked(keys, {
      kind: 'totp',
      userId,
      lockSeconds: this.totpLockSeconds,
      entityManager,
    });

    const credential = await this.totpCredentialRepo.findByUserId(
      userId,
      entityManager,
    );
    if (!credential) {
      throw AppException.unauthorized(
        ErrorCode.AUTH_INVALID_CREDENTIALS,
        'error.unauthorized',
      );
    }

    const secret = this.encryptionService
      .decrypt(credential.encryptedSecret, credential.keyVersion, userId)
      .toString('utf8');
    const matchedStep = this.totpCrypto.verifyCode(secret, code);
    if (matchedStep === null) {
      throw await this.recordFailureException(
        keys,
        this.totpMaxFailedAttempts,
        this.totpLockSeconds,
        { kind: 'totp', userId, scope: 'user', entityManager },
      );
    }

    const existingLastUsedStep =
      credential.lastUsedStep === null
        ? null
        : Number(credential.lastUsedStep);

    // Replay of the immediately accepted step (e.g. double-click/retry) must not cause lockouts
    if (
      existingLastUsedStep !== null &&
      matchedStep === existingLastUsedStep
    ) {
      this.emitSecurityEvent<TotpVerificationFailedEvent>(
        SECURITY_EVENTS.TOTP_VERIFICATION_FAILED,
        {
          userId,
          scope: 'user',
          sameStepReplay: true,
          occurredAt: new Date(),
          context: this.requestContext?.get(),
        },
        entityManager,
      );
      throw AppException.badRequest(ErrorCode.OTP_INVALID, 'error.otp.invalid');
    }

    if (existingLastUsedStep !== null && matchedStep < existingLastUsedStep) {
      throw await this.recordFailureException(
        keys,
        this.totpMaxFailedAttempts,
        this.totpLockSeconds,
        { kind: 'totp', userId, scope: 'user', entityManager },
      );
    }

    const reencrypted = this.encryptionService.needsReencryption(
      credential.keyVersion,
    )
      ? (() => {
          const next = this.encryptionService.encrypt(secret, userId);
          return {
            encryptedSecret: next.ciphertext,
            keyVersion: next.keyVersion,
          };
        })()
      : null;

    const updated = await this.totpCredentialRepo.updateLastUsedStepIfNewer(
      userId,
      matchedStep,
      reencrypted,
      entityManager,
    );
    if (!updated) {
      this.emitSecurityEvent<TotpVerificationFailedEvent>(
        SECURITY_EVENTS.TOTP_VERIFICATION_FAILED,
        {
          userId,
          scope: 'user',
          sameStepReplay: true,
          occurredAt: new Date(),
          context: this.requestContext?.get(),
        },
        entityManager,
      );
      throw AppException.badRequest(ErrorCode.OTP_INVALID, 'error.otp.invalid');
    }

    await this.resetAttempts(keys);
  }

  async consumeRecoveryCode(
    userId: string,
    rawCode: string,
    entityManager: EntityManager,
  ): Promise<number> {
    const keys = this.recoveryAttemptKeys(userId);
    await this.assertNotLocked(keys, {
      kind: 'recovery',
      userId,
      lockSeconds: this.recoveryLockSeconds,
      entityManager,
    });

    const normalized = normalizeRecoveryCode(rawCode);
    if (normalized === null) {
      throw await this.recordFailureException(
        keys,
        this.recoveryMaxFailedAttempts,
        this.recoveryLockSeconds,
        { kind: 'recovery', userId, entityManager },
      );
    }

    const candidateHashes = this.pepperService.hashForAllVersions(
      HashPurpose.RECOVERY_CODE,
      normalized,
    );
    const consumed = await this.recoveryCodeRepo.consumeIfUnused(
      userId,
      candidateHashes,
      entityManager,
    );
    if (!consumed) {
      throw await this.recordFailureException(
        keys,
        this.recoveryMaxFailedAttempts,
        this.recoveryLockSeconds,
        { kind: 'recovery', userId, entityManager },
      );
    }

    await this.resetAttempts(keys);
    return this.recoveryCodeRepo.countUnused(userId, entityManager);
  }

  countRemainingRecoveryCodes(
    userId: string,
    entityManager?: EntityManager,
  ): Promise<number> {
    return this.recoveryCodeRepo.countUnused(userId, entityManager);
  }

  async regenerateRecoveryCodes(
    userId: string,
    entityManager: EntityManager,
  ): Promise<string[]> {
    const formattedCodes: string[] = [];
    const records: Array<{ codeHash: Buffer; pepperVersion: number }> = [];

    for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
      const normalized = encodeCrockford80Bits(
        randomBytes(RECOVERY_CODE_ENTROPY_BYTES),
      );
      const { hash, version } = this.pepperService.hash(
        HashPurpose.RECOVERY_CODE,
        normalized,
      );
      formattedCodes.push(formatRecoveryCode(normalized));
      records.push({ codeHash: hash, pepperVersion: version });
    }

    await this.recoveryCodeRepo.replaceForUser(userId, records, entityManager);
    return formattedCodes;
  }

  async removeAllForUser(
    userId: string,
    entityManager: EntityManager,
  ): Promise<void> {
    await this.recoveryCodeRepo.deleteForUser(userId, entityManager);
    await this.totpCredentialRepo.deleteForUser(userId, entityManager);
  }

  async clearPendingState(userId: string): Promise<void> {
    const [stateSegment, claimSegment] = this.enrollmentSegments(userId);
    await Promise.all([
      this.cache.del(stateSegment, REDIS_PREFIXES.AUTH),
      this.cache.del(claimSegment, REDIS_PREFIXES.AUTH),
    ]).catch((error: unknown) => {
      this.logger.warn('Failed to clear pending TOTP setup state', {
        userId,
        error: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }

  private async assertNotLocked(
    keys: AttemptKeys,
    audit: {
      kind: 'totp' | 'recovery';
      userId: string;
      lockSeconds: number;
      entityManager?: EntityManager;
    },
  ): Promise<void> {
    const lockRemainingMs = await this.cache.runScript<number>(LOCK_TTL, [
      keys.lock,
    ]);
    if (lockRemainingMs > 0) {
      const lockSeconds = Math.max(1, Math.ceil(lockRemainingMs / 1000));
      if (audit.kind === 'totp') {
        this.emitSecurityEvent<TotpLockedEvent>(
          SECURITY_EVENTS.TOTP_LOCKED,
          {
            userId: audit.userId,
            lockSeconds,
            occurredAt: new Date(),
            context: this.requestContext?.get(),
          },
          audit.entityManager,
        );
      } else {
        this.emitSecurityEvent<RecoveryCodeLockedEvent>(
          SECURITY_EVENTS.RECOVERY_CODE_LOCKED,
          {
            userId: audit.userId,
            lockSeconds,
            occurredAt: new Date(),
            context: this.requestContext?.get(),
          },
          audit.entityManager,
        );
      }
      throw AppException.tooManyRequests(
        ErrorCode.RATE_LIMITED,
        'error.otp.locked',
        lockRemainingMs,
      );
    }
  }

  private async recordFailureException(
    keys: AttemptKeys,
    threshold: number,
    lockSeconds: number,
    audit: {
      kind: 'totp' | 'recovery';
      userId: string;
      scope?: 'user' | 'setup';
      entityManager?: EntityManager;
    },
  ): Promise<AppException> {
    const [status, lockRemainingMs] = await this.cache.runScript<
      [number, number]
    >(RECORD_FAILURE, [keys.failures, keys.lock], [threshold, lockSeconds]);

    if (audit.kind === 'totp') {
      this.emitSecurityEvent<TotpVerificationFailedEvent>(
        SECURITY_EVENTS.TOTP_VERIFICATION_FAILED,
        {
          userId: audit.userId,
          scope: audit.scope ?? 'user',
          sameStepReplay: false,
          occurredAt: new Date(),
          context: this.requestContext?.get(),
        },
        audit.entityManager,
      );
    } else {
      this.emitSecurityEvent<RecoveryCodeFailedEvent>(
        SECURITY_EVENTS.RECOVERY_CODE_FAILED,
        {
          userId: audit.userId,
          occurredAt: new Date(),
          context: this.requestContext?.get(),
        },
        audit.entityManager,
      );
    }

    if (
      status === AttemptStatus.LOCKED ||
      status === AttemptStatus.NEWLY_LOCKED
    ) {
      const effectiveLockSeconds = Math.max(
        1,
        Math.ceil(lockRemainingMs / 1000),
      );
      if (audit.kind === 'totp') {
        this.emitSecurityEvent<TotpLockedEvent>(
          SECURITY_EVENTS.TOTP_LOCKED,
          {
            userId: audit.userId,
            lockSeconds: effectiveLockSeconds,
            occurredAt: new Date(),
            context: this.requestContext?.get(),
          },
          audit.entityManager,
        );
      } else {
        this.emitSecurityEvent<RecoveryCodeLockedEvent>(
          SECURITY_EVENTS.RECOVERY_CODE_LOCKED,
          {
            userId: audit.userId,
            lockSeconds: effectiveLockSeconds,
            occurredAt: new Date(),
            context: this.requestContext?.get(),
          },
          audit.entityManager,
        );
      }
      return AppException.tooManyRequests(
        ErrorCode.RATE_LIMITED,
        'error.otp.locked',
        lockRemainingMs,
      );
    }

    return AppException.badRequest(ErrorCode.OTP_INVALID, 'error.otp.invalid');
  }

  private emitSecurityEvent<T>(
    eventName: string,
    payload: T,
    entityManager?: EntityManager,
  ): void {
    const emit = () => {
      this.eventEmitter?.emit(eventName, payload);
    };
    if (entityManager && this.transactionService) {
      this.transactionService.afterExit(entityManager, emit);
      return;
    }
    emit();
  }

  private async resetAttempts(keys: AttemptKeys): Promise<void> {
    await this.cache.runScript(RESET_ATTEMPT, [keys.failures, keys.lock]);
  }

  private userDigest(userId: string): string {
    return this.redisKeyHasher.digest(HashPurpose.TOTP_STATE, userId);
  }

  private enrollmentSegments(userId: string): [string, string] {
    const digest = this.userDigest(userId);
    return [`{${digest}}:totp-setup-state`, `{${digest}}:totp-setup-claim`];
  }

  private totpAttemptKeys(userId: string): AttemptKeys {
    const digest = this.userDigest(userId);
    return {
      failures: this.cache.buildKey(
        `{${digest}}:totp-failures`,
        REDIS_PREFIXES.AUTH,
      ),
      lock: this.cache.buildKey(`{${digest}}:totp-lock`, REDIS_PREFIXES.AUTH),
    };
  }

  private recoveryAttemptKeys(userId: string): AttemptKeys {
    const digest = this.userDigest(userId);
    return {
      failures: this.cache.buildKey(
        `{${digest}}:recovery-failures`,
        REDIS_PREFIXES.AUTH,
      ),
      lock: this.cache.buildKey(
        `{${digest}}:recovery-lock`,
        REDIS_PREFIXES.AUTH,
      ),
    };
  }

  private isValidPendingState(value: unknown): value is PendingSetupRedisState {
    if (typeof value !== 'object' || value === null) return false;
    const state = value as Partial<PendingSetupRedisState>;
    return (
      typeof state.encryptedSecretBase64 === 'string' &&
      state.encryptedSecretBase64.length > 0 &&
      typeof state.keyVersion === 'number' &&
      Number.isInteger(state.keyVersion) &&
      state.keyVersion >= 1 &&
      typeof state.operationId === 'string' &&
      state.operationId.length > 0
    );
  }

  private get setupTtlSeconds(): number {
    return this.config.get('TOTP_SETUP_TTL_SECONDS', { infer: true });
  }

  private get totpMaxFailedAttempts(): number {
    return this.config.get('TOTP_MAX_FAILED_ATTEMPTS', { infer: true });
  }

  private get totpLockSeconds(): number {
    return this.config.get('TOTP_LOCK_SECONDS', { infer: true });
  }

  private get recoveryMaxFailedAttempts(): number {
    return this.config.get('RECOVERY_CODE_MAX_FAILED_ATTEMPTS', { infer: true });
  }

  private get recoveryLockSeconds(): number {
    return this.config.get('RECOVERY_CODE_LOCK_SECONDS', { infer: true });
  }
}
