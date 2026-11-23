import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { EnvConfig } from '@config/env.schema.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import { PENDING_STATE_SCRIPTS } from '@infrastructure/redis/lua/pending-state.scripts.js';
import { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';
import type {
  ClaimedOAuthHandoff,
  ClaimedOAuthTxState,
  OAuthHandoffState,
  OAuthTxMode,
  OAuthTxState,
} from '../interfaces/oauth.interface.js';

const VALID_PROVIDERS = new Set<string>(Object.values(OAuthProvider));

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function timingSafeHexEquals(
  rawValue: string | undefined,
  expectedHex: string,
): boolean {
  if (typeof rawValue !== 'string' || rawValue.length === 0) return false;
  const actualHex = sha256Hex(rawValue);
  const actualBuf = Buffer.from(actualHex, 'utf8');
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

@Injectable()
export class OAuthStateService {
  constructor(
    private readonly cache: CacheService,
    private readonly pepperService: PepperService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async createTxState(params: {
    provider: OAuthProvider;
    mode: OAuthTxMode;
    userId?: string;
    state: string;
    codeVerifier: string;
    nonce: string;
  }): Promise<{ browserBinding: string; expiresAt: Date }> {
    const browserBinding = randomBytes(32).toString('base64url');
    const ttlSeconds = this.config.get('OAUTH_STATE_TTL_SECONDS', {
      infer: true,
    });
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + ttlSeconds * 1000);

    const payload: OAuthTxState = {
      provider: params.provider,
      mode: params.mode,
      ...(params.userId ? { userId: params.userId } : {}),
      codeVerifier: params.codeVerifier,
      nonce: params.nonce,
      bindingHash: sha256Hex(browserBinding),
      issuedAt: issuedAt.toISOString(),
    };

    const [stateSegment, claimSegment] = this.txSegments(params.state);
    await this.cache.set(stateSegment, payload, {
      namespace: REDIS_PREFIXES.AUTH,
      ttlSeconds,
      jitterSeconds: 0,
    });
    await this.cache.del(claimSegment, REDIS_PREFIXES.AUTH);

    return { browserBinding, expiresAt };
  }

  async claimTxState(
    state: string,
    browserBinding: string | undefined,
  ): Promise<ClaimedOAuthTxState | null> {
    if (!state) return null;

    const [stateSegment, claimSegment] = this.txSegments(state);
    const stateKey = this.cache.buildKey(stateSegment, REDIS_PREFIXES.AUTH);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    const claimId = randomUUID();

    const claimed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.claim,
      [stateKey, claimKey],
      [claimId],
    );
    if (claimed !== 1) return null;

    let raw: OAuthTxState | null;
    try {
      raw = await this.cache.get<OAuthTxState>(
        stateSegment,
        REDIS_PREFIXES.AUTH,
      );
    } catch (error) {
      await this.releaseTxState(state, claimId);
      throw error;
    }

    if (
      !this.isValidTxState(raw) ||
      !timingSafeHexEquals(browserBinding, raw.bindingHash)
    ) {
      await this.releaseTxState(state, claimId);
      return null;
    }

    return { claimId, state: raw };
  }

  async releaseTxState(state: string, claimId: string): Promise<void> {
    const [, claimSegment] = this.txSegments(state);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.release,
      [claimKey],
      [claimId],
    );
  }

  async consumeTxState(state: string, claimId: string): Promise<boolean> {
    const [stateSegment, claimSegment] = this.txSegments(state);
    const stateKey = this.cache.buildKey(stateSegment, REDIS_PREFIXES.AUTH);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    const consumed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.consume,
      [stateKey, claimKey],
      [claimId],
    );
    return consumed === 1;
  }

  async createHandoff(params: {
    userId: string;
    provider: OAuthProvider;
    userAgent: string;
  }): Promise<{
    handoffCode: string;
    handoffBinding: string;
    expiresAt: Date;
  }> {
    const handoffCode = randomBytes(32).toString('base64url');
    const handoffBinding = randomBytes(32).toString('base64url');
    const ttlSeconds = this.config.get('OAUTH_HANDOFF_TTL_SECONDS', {
      infer: true,
    });
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + ttlSeconds * 1000);

    const payload: OAuthHandoffState = {
      userId: params.userId,
      provider: params.provider,
      bindingHash: sha256Hex(handoffBinding),
      uaHash: sha256Hex(params.userAgent),
      issuedAt: issuedAt.toISOString(),
    };

    const [stateSegment, claimSegment] = this.handoffSegments(handoffCode);
    await this.cache.set(stateSegment, payload, {
      namespace: REDIS_PREFIXES.AUTH,
      ttlSeconds,
      jitterSeconds: 0,
    });
    await this.cache.del(claimSegment, REDIS_PREFIXES.AUTH);

    return { handoffCode, handoffBinding, expiresAt };
  }

  async claimHandoff(
    handoffCode: string,
    handoffBinding: string | undefined,
    userAgent: string,
  ): Promise<ClaimedOAuthHandoff | null> {
    if (!handoffCode) return null;

    const [stateSegment, claimSegment] = this.handoffSegments(handoffCode);
    const stateKey = this.cache.buildKey(stateSegment, REDIS_PREFIXES.AUTH);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    const claimId = randomUUID();

    const claimed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.claim,
      [stateKey, claimKey],
      [claimId],
    );
    if (claimed !== 1) return null;

    let raw: OAuthHandoffState | null;
    try {
      raw = await this.cache.get<OAuthHandoffState>(
        stateSegment,
        REDIS_PREFIXES.AUTH,
      );
    } catch (error) {
      await this.releaseHandoff(handoffCode, claimId);
      throw error;
    }

    if (
      !this.isValidHandoffState(raw) ||
      !timingSafeHexEquals(handoffBinding, raw.bindingHash) ||
      !timingSafeHexEquals(userAgent, raw.uaHash)
    ) {
      await this.releaseHandoff(handoffCode, claimId);
      return null;
    }

    return { claimId, handoff: raw };
  }

  async releaseHandoff(handoffCode: string, claimId: string): Promise<void> {
    const [, claimSegment] = this.handoffSegments(handoffCode);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.release,
      [claimKey],
      [claimId],
    );
  }

  async consumeHandoff(
    handoffCode: string,
    claimId: string,
  ): Promise<boolean> {
    const [stateSegment, claimSegment] = this.handoffSegments(handoffCode);
    const stateKey = this.cache.buildKey(stateSegment, REDIS_PREFIXES.AUTH);
    const claimKey = this.cache.buildKey(claimSegment, REDIS_PREFIXES.AUTH);
    const consumed = await this.cache.runScript<number>(
      PENDING_STATE_SCRIPTS.consume,
      [stateKey, claimKey],
      [claimId],
    );
    return consumed === 1;
  }

  private txSegments(state: string): [string, string] {
    const digest = this.pepperService
      .hash(HashPurpose.OAUTH_STATE, state)
      .hash.toString('hex');
    return [`{${digest}}:oauth-state`, `{${digest}}:oauth-claim`];
  }

  private handoffSegments(handoffCode: string): [string, string] {
    const digest = this.pepperService
      .hash(HashPurpose.OAUTH_HANDOFF, handoffCode)
      .hash.toString('hex');
    return [`{${digest}}:oauth-handoff`, `{${digest}}:oauth-handoff-claim`];
  }

  private isValidTxState(value: unknown): value is OAuthTxState {
    if (typeof value !== 'object' || value === null) return false;
    const tx = value as Partial<OAuthTxState>;
    const validMode = tx.mode === 'login' || tx.mode === 'link';
    const validUserId =
      tx.mode === 'link'
        ? typeof tx.userId === 'string' && tx.userId.length > 0
        : tx.userId === undefined;
    return (
      typeof tx.provider === 'string' &&
      VALID_PROVIDERS.has(tx.provider) &&
      validMode &&
      validUserId &&
      typeof tx.codeVerifier === 'string' &&
      tx.codeVerifier.length > 0 &&
      typeof tx.nonce === 'string' &&
      tx.nonce.length > 0 &&
      typeof tx.bindingHash === 'string' &&
      tx.bindingHash.length === 64 &&
      typeof tx.issuedAt === 'string' &&
      Number.isFinite(Date.parse(tx.issuedAt))
    );
  }

  private isValidHandoffState(value: unknown): value is OAuthHandoffState {
    if (typeof value !== 'object' || value === null) return false;
    const handoff = value as Partial<OAuthHandoffState>;
    return (
      typeof handoff.userId === 'string' &&
      handoff.userId.length > 0 &&
      typeof handoff.provider === 'string' &&
      VALID_PROVIDERS.has(handoff.provider) &&
      typeof handoff.bindingHash === 'string' &&
      handoff.bindingHash.length === 64 &&
      typeof handoff.uaHash === 'string' &&
      handoff.uaHash.length === 64 &&
      typeof handoff.issuedAt === 'string' &&
      Number.isFinite(Date.parse(handoff.issuedAt))
    );
  }
}
