import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import type { SupportedLanguage } from '@common/types/i18n.type.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import {
  SIGNUP_TOKEN_COOKIE_NAME,
  SIGNUP_TOKEN_TTL_SECONDS,
} from '@infrastructure/cookies/cookie.constants.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { TransactionService } from '@infrastructure/database/transaction.service.js';
import { MailProducer } from '@infrastructure/mail/mail.producer.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { loadLuaScript } from '@infrastructure/redis/lua/lua-script.js';
import { AuthSessionIssuer } from '@modules/iam/auth/services/auth-session-issuer.service.js';
import { UserCredentialRepository } from '@modules/iam/credentials/repositories/user-credential.repository.js';
import { CompleteSignupDto } from '@modules/iam/auth/dtos/signup.dto.js';
import { OTPTypeEnum } from '@common/enums/otp-type.enum.js';
import { OtpService } from '@modules/iam/otp/otp.service.js';
import { UsersService } from '@modules/iam/users/users.service.js';
import { AuthAuditEventType } from '@modules/iam/auth-audit/enums/auth-audit-event-type.enum.js';
import { AuthAuditOutcome } from '@modules/iam/auth-audit/enums/auth-audit-outcome.enum.js';
import { AuthAuditSeverity } from '@modules/iam/auth-audit/enums/auth-audit-severity.enum.js';
import { AuthAuditService } from '@modules/iam/auth-audit/services/auth-audit.service.js';
import { Injectable } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { QueryFailedError } from 'typeorm';
import type { SessionTokenResult } from '../interfaces/auth-session.interface.js';
import type { SignupTokenMetadata } from '../interfaces/signup.interface.js';

const SIGNUP_CLAIM_LEASE_SECONDS = 30;
const CLAIM_SIGNUP = loadLuaScript(
  '../lua/claim-signup-token.lua',
  import.meta.dirname,
);
const RELEASE_SIGNUP = loadLuaScript(
  '../lua/release-signup-token.lua',
  import.meta.dirname,
);
const SIGNUP_START_MIN_RESPONSE_MS = 200;


@Injectable()
export class SignupService {
  constructor(
    private readonly otpService: OtpService,
    private readonly redisKeyHasher: RedisKeyHasherService,
    private readonly hashingService: HashingService,
    private readonly cache: CacheService,
    private readonly cookieService: CookieService,
    private readonly transactionService: TransactionService,
    private readonly usersService: UsersService,
    private readonly userCredentialRepo: UserCredentialRepository,
    private readonly mailProducer: MailProducer,
    private readonly authSessionIssuer: AuthSessionIssuer,
    private readonly authAudit: AuthAuditService,
  ) {}

  async signupStart(email: string) {
    const startedAt = performance.now();
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const user = await this.usersService.findByNormalizedEmail(normalizedEmail);
      if (!user) {
        try {
          await this.otpService.requestOTP(
            normalizedEmail,
            OTPTypeEnum.CONFIRM_EMAIL,
          );
        } catch (error) {
          if (
            !(error instanceof AppException) ||
            error.code !== ErrorCode.RATE_LIMITED
          ) {
            throw error;
          }
        }
        return { status: 'sent' as const, cooldownMs: 0 };
      }

      const slot = await this.otpService.acquireMailSlot(
        normalizedEmail,
        'account-exists',
      );
      if (slot) {
        try {
          await this.mailProducer.enqueueAccountExistsEmail({
            email: normalizedEmail,
            userName: user.displayName ?? undefined,
          });
        } catch (error) {
          await this.otpService.releaseMailSlot(slot).catch(() => undefined);
          throw error;
        }
      }
      return { status: 'sent' as const, cooldownMs: 0 };
    } finally {
      const remainingMs =
        SIGNUP_START_MIN_RESPONSE_MS - (performance.now() - startedAt);
      if (remainingMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, remainingMs));
      }
    }
  }

  signupResend(email: string) {
    return this.signupStart(email);
  }

  async signupVerify(
    email: string,
    code: string,
    userAgent: string,
    reply: FastifyReply,
  ): Promise<void> {
    try {
      await this.otpService.verifyOTP(email, code, OTPTypeEnum.CONFIRM_EMAIL);
    } catch (error) {
      if (
        error instanceof AppException &&
        [
          ErrorCode.OTP_EXPIRED,
          ErrorCode.OTP_INVALID,
          ErrorCode.RATE_LIMITED,
        ].includes(error.code)
      ) {
        throw AppException.badRequest(
          ErrorCode.OTP_INVALID,
          'error.otp.invalid',
        );
      }
      throw error;
    }

    const signupToken = randomBytes(32).toString('base64url');
    const tokenHash = this.redisKeyHasher.digest(
      HashPurpose.SIGNUP_TOKEN,
      signupToken,
    );
    const normalizedEmail = email.trim().toLowerCase();
    const uaHash = createHash('sha256').update(userAgent).digest('hex');

    await this.cache.set(
      tokenHash,
      { email: normalizedEmail, uaHash },
      {
        ttlSeconds: SIGNUP_TOKEN_TTL_SECONDS,
        namespace: REDIS_PREFIXES.SIGNUP_TOKEN,
        jitterSeconds: 0,
      },
    );

    this.cookieService.setSignupToken(reply, signupToken);
    this.authAudit.emitPostTx({
      eventType: AuthAuditEventType.SIGNUP_VERIFIED,
      outcome: AuthAuditOutcome.SUCCESS,
      severity: AuthAuditSeverity.INFO,
      identifier: normalizedEmail,
    });
  }

  async signupComplete(
    dto: CompleteSignupDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<SessionTokenResult> {
    const { password } = dto;
    const signupToken = this.cookieService.get(
      reply.request,
      SIGNUP_TOKEN_COOKIE_NAME,
    );

    if (!signupToken) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }

    const tokenHash = this.redisKeyHasher.digest(
      HashPurpose.SIGNUP_TOKEN,
      signupToken,
    );
    const signupData = await this.cache.get<SignupTokenMetadata>(
      tokenHash,
      REDIS_PREFIXES.SIGNUP_TOKEN,
    );
    const inValidToken =
      !signupData ||
      typeof signupData.email !== 'string' ||
      typeof signupData.uaHash !== 'string';

    if (inValidToken) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }

    const uaHash = createHash('sha256')
      .update(deviceInfo.userAgent)
      .digest('hex');
    if (signupData.uaHash !== uaHash) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }

    const claimOwner = randomUUID();
    const claimKey = this.cache.buildKey(
      tokenHash,
      REDIS_PREFIXES.SIGNUP_CLAIM,
    );
    const signupKey = this.cache.buildKey(
      tokenHash,
      REDIS_PREFIXES.SIGNUP_TOKEN,
    );
    const claimed = await this.cache.runScript<number>(
      CLAIM_SIGNUP,
      [signupKey, claimKey],
      [claimOwner, SIGNUP_CLAIM_LEASE_SECONDS],
    );
    if (claimed !== 1) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }

    let databaseCommitted = false;
    try {
      const { hash: passwordHash, pepperVersion } =
        await this.hashingService.hash(password);
      const { session: result, userId } =
        await this.transactionService.runInTransaction(
          async (entityManager) => {
            const locale = dto.locale ?? ('en' as SupportedLanguage);
            const user = await this.usersService.createUser(
              {
                email: signupData.email,
                displayName: dto.displayName ?? '',
                locale,
                markEmailVerified: true,
              },
              entityManager,
            );
            await this.userCredentialRepo.createCredential(
              {
                userId: user.id,
                passwordHash,
                pepperVersion,
              },
              entityManager,
            );
            const created = await this.authSessionIssuer.createSessionWithin(
              entityManager,
              { id: user.id, role: user.role },
              deviceInfo,
            );
            await this.authAudit.recordInTransaction(
              {
                eventType: AuthAuditEventType.SIGNUP_COMPLETED,
                outcome: AuthAuditOutcome.SUCCESS,
                severity: AuthAuditSeverity.INFO,
                userId: user.id,
                sessionId: created.sessionId,
                metadata: { locale  , displayName: dto.displayName ?? '' },
                ipAddress: deviceInfo.ipAddress,
                userAgent: deviceInfo.userAgent,
                deviceId: deviceInfo.deviceId,
              },
              entityManager,
            );
            return { session: created, userId: user.id };
          },
        );
      databaseCommitted = true;

      try {
        return await this.authSessionIssuer.finalize(result, reply, {
          beforeActivation: async () => {
            await this.cache.del(tokenHash, REDIS_PREFIXES.SIGNUP_TOKEN);
            await this.cache.del(tokenHash, REDIS_PREFIXES.SIGNUP_CLAIM);
          },
          afterCookie: async () => {
            this.cookieService.clearSignupToken(reply);
          },
        });
      } catch (finalizeError) {
        this.authAudit.emitPostTx({
          eventType: AuthAuditEventType.LOGIN_FAILED,
          outcome: AuthAuditOutcome.FAILURE,
          severity: AuthAuditSeverity.WARN,
          userId,
          failureReason: 'activation_failed',
          metadata: { compensatedSessionId: result.sessionId },
          ipAddress: deviceInfo.ipAddress,
          userAgent: deviceInfo.userAgent,
          deviceId: deviceInfo.deviceId,
        });
        throw finalizeError;
      }
    } catch (error) {
      if (this.isDuplicateEmail(error)) {
        await this.cache.del(tokenHash, REDIS_PREFIXES.SIGNUP_TOKEN);
        await this.cache.del(tokenHash, REDIS_PREFIXES.SIGNUP_CLAIM);
        throw AppException.conflict(ErrorCode.AUTH_EMAIL_ALREADY_EXISTS);
      }
      if (!databaseCommitted) {
        await this.cache.runScript<number>(
          RELEASE_SIGNUP,
          [claimKey],
          [claimOwner],
        );
      }
      throw error;
    }
  }

  private isDuplicateEmail(error: unknown): boolean {
    if (!(error instanceof QueryFailedError)) return false;
    const driverError = error.driverError as {
      code?: string;
      constraint?: string;
    };
    return (
      driverError.code === '23505' &&
      driverError.constraint === 'users_email_uq'
    );
  }
}
