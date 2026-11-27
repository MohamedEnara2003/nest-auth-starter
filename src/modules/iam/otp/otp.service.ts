import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt, randomUUID } from 'node:crypto';
import { getEnv } from '@config/configuration.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { OTPTypeEnum } from '@common/enums/otp-type.enum.js';
import { RequestScriptStatus, VerifyScriptStatus } from './enums/otp.enum.js';
import { OTP_SCRIPTS } from './otp.scripts.js';
import type { I18nPath } from '@common/i18n/generated/i18n.generated.js';
import {
  type MailDispatchPurpose,
  type MailDispatchSlot,
  OtpKeys,
  OtpRequestResult,
} from './interfaces/otp.interface.js';

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly cache: CacheService,
    private readonly pepperService: PepperService,
    private readonly mailProducer: MailProducer,
    private readonly config: ConfigService,
  ) {}

  async requestOTP(
    email: string,
    type: OTPTypeEnum,
    name?: string,
    scopeId?: string,
  ): Promise<OtpRequestResult> {
    const normalizedEmail = this.normalize(email);
    const keys = this.keys(normalizedEmail, type, scopeId);
    const otp = this.generateOtp();
    const codeHash = this.hashOtp(normalizedEmail, otp, type, scopeId);

    const [status, pttl] = await this.cache.runScript<[number, number]>(
      OTP_SCRIPTS.request,
      [keys.code, keys.retry, keys.resend, keys.cooldown, keys.lock],
      [
        codeHash,
        this.expirationTime,
        this.shortCooldownTime,
        this.resendWindowTime,
        this.maxResendCount,
      ],
    );

    switch (status) {
      case RequestScriptStatus.SENT:
        break;
      case RequestScriptStatus.COOLDOWN:
        this.throwRateLimited('error.otp.cooldown', pttl);
      case RequestScriptStatus.RESEND_LIMIT_REACHED:
        this.throwRateLimited('error.otp.resendLimitReached', pttl);
      case RequestScriptStatus.LOCKED:
        this.throwRateLimited('error.otp.locked', pttl);
      default:
        this.throwUnexpectedScriptStatus('request', status);
    }

    try {
      await this.mailProducer.enqueueOtpEmail({
        email: normalizedEmail,
        type,
        userName: name,
        OTP: otp,
      });
    } catch (error) {
      await this.rollbackRequest(keys, codeHash).catch((rollbackError) => {
        this.logger.error(
          `Failed to rollback OTP request for type=${type}`,
          rollbackError instanceof Error ? rollbackError.stack : rollbackError,
        );
        throw rollbackError;
      });
      throw error;
    }

    return { status: 'sent', cooldownMs: Math.max(pttl, 0) };
  }

  async verifyOTP(
    email: string,
    otp: string,
    type: OTPTypeEnum,
    scopeId?: string,
  ): Promise<void> {
    const normalizedEmail = this.normalize(email);
    const keys = this.keys(normalizedEmail, type, scopeId);
    const codeHash = this.hashOtp(normalizedEmail, otp, type, scopeId);

    const [status, pttl] = await this.cache.runScript<[number, number]>(
      OTP_SCRIPTS.verify,
      [keys.code, keys.retry, keys.resend, keys.cooldown, keys.lock],
      [codeHash, this.maxRetryCount, this.longCooldownTime],
    );

    switch (status) {
      case VerifyScriptStatus.VALID:
        return;
      case VerifyScriptStatus.EXPIRED:
        throw AppException.badRequest(
          ErrorCode.OTP_EXPIRED,
          'error.otp.expired',
        );
      case VerifyScriptStatus.INVALID:
        throw AppException.badRequest(
          ErrorCode.OTP_INVALID,
          'error.otp.invalid',
        );
      case VerifyScriptStatus.LOCKED:
        this.throwRateLimited('error.otp.locked', pttl);
      default:
        this.throwUnexpectedScriptStatus('verify', status);
    }
  }

  async acquireMailSlot(
    email: string,
    purpose: MailDispatchPurpose,
  ): Promise<MailDispatchSlot | null> {
    const normalizedEmail = this.normalize(email);
    const id = this.pepperService
      .hash(HashPurpose.OTP, `${normalizedEmail}:notice:${purpose}`)
      .hash.toString('hex');
    const cooldownKey = this.cache.buildKey(
      `{${id}}:cooldown`,
      REDIS_PREFIXES.OTP,
    );
    const resendKey = this.cache.buildKey(
      `{${id}}:resend`,
      REDIS_PREFIXES.OTP,
    );
    const token = randomUUID();

    const acquired = await this.cache.runScript<number>(
      OTP_SCRIPTS.acquireMailSlot,
      [cooldownKey, resendKey],
      [
        token,
        this.shortCooldownTime,
        this.resendWindowTime,
        this.maxResendCount,
      ],
    );

    if (acquired !== 1) {
      return null;
    }

    return { cooldownKey, resendKey, token };
  }

  async releaseMailSlot(slot: MailDispatchSlot): Promise<void> {
    await this.cache.runScript<number>(
      OTP_SCRIPTS.rollbackMailSlot,
      [slot.cooldownKey, slot.resendKey],
      [slot.token],
    );
  }

  private throwRateLimited(message: I18nPath, pttlMs: number): never {
    throw AppException.tooManyRequests(
      ErrorCode.RATE_LIMITED,
      message,
      Math.max(pttlMs, 0),
    );
  }

  private throwUnexpectedScriptStatus(
    operation: 'request' | 'verify',
    status: number,
  ): never {
    this.logger.error(`Unexpected OTP ${operation} script status: ${status}`);
    throw AppException.internalError('error.internalError');
  }

  private async rollbackRequest(
    keys: OtpKeys,
    codeHash: string,
  ): Promise<void> {
    await this.cache.runScript(
      OTP_SCRIPTS.rollback,
      [keys.code, keys.cooldown, keys.resend],
      [codeHash],
    );
  }

  private generateOtp(): string {
    return String(randomInt(100000, 1000000));
  }

  private normalize(email: string): string {
    return email.trim().toLowerCase();
  }

  /**
   * Hash tag {identifier} => all 5 keys land in the same Redis Cluster slot.
   * `cooldown` paces resends; `lock` survives a brute-force lockout and must
   * never be reused for resend pacing.
   */
  private keys(
    normalizedEmail: string,
    type: OTPTypeEnum,
    scopeId?: string,
  ): OtpKeys {
    const scope = scopeId === undefined ? '' : `:${scopeId}`;
    const id = this.pepperService
      .hash(HashPurpose.OTP, `${normalizedEmail}:${type}${scope}`)
      .hash.toString('hex');
    const build = (suffix: string) =>
      this.cache.buildKey(`{${id}}:${suffix}`, REDIS_PREFIXES.OTP);

    return {
      code: build('code'),
      retry: build('retry'),
      resend: build('resend'),
      cooldown: build('cooldown'),
      lock: build('lock'),
    };
  }

  private hashOtp(
    normalizedEmail: string,
    otp: string,
    type: OTPTypeEnum,
    scopeId?: string,
  ): string {
    const scope = scopeId === undefined ? '' : `:${scopeId}`;
    return this.pepperService
      .hash(HashPurpose.OTP, `${normalizedEmail}:${type}${scope}:${otp}`)
      .hash.toString('hex');
  }

  private get expirationTime(): number {
    return getEnv(this.config, 'OTP_EXPIRATION_TIME');
  }

  private get maxRetryCount(): number {
    return getEnv(this.config, 'MAX_RETRY_COUNT');
  }

  private get shortCooldownTime(): number {
    return getEnv(this.config, 'SHORT_COOLDOWN_TIME');
  }

  private get longCooldownTime(): number {
    return getEnv(this.config, 'LONG_COOLDOWN_TIME');
  }

  private get resendWindowTime(): number {
    return getEnv(this.config, 'OTP_RESEND_WINDOW_TIME');
  }

  private get maxResendCount(): number {
    return getEnv(this.config, 'MAX_RESEND_COUNT');
  }
}
