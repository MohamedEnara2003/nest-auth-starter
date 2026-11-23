import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as oidc from 'openid-client';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import type { EnvConfig } from '@config/env.schema.js';
import { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';
import {
  GOOGLE_OIDC_CLIENT_OPTIONS,
  GOOGLE_OIDC_ISSUER_URL,
  GOOGLE_OIDC_PROMPT,
  GOOGLE_OIDC_SCOPES,
  OAUTH_DISCOVERY_CACHE_TTL_MS,
} from '../constants/oauth.constants.js';
import type {
  GoogleOidcClientOptions,
  VerifiedOidcProfile,
} from '../interfaces/oauth.interface.js';

const EMAIL_FORMAT_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MAX_SUBJECT_LENGTH = 255;
const MAX_EMAIL_LENGTH = 320;
const MAX_DISPLAY_NAME_LENGTH = 100;

export interface GoogleAuthorizationRequest {
  authorizationUrl: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface ExchangeAuthorizationCodeParams {
  rawQuery: string;
  codeVerifier: string;
  expectedState: string;
  expectedNonce: string;
}

@Injectable()
export class GoogleOidcClientService {
  private cachedConfig: oidc.Configuration | null = null;
  private cachedConfigExpiresAt = 0;
  private inflightDiscovery: Promise<oidc.Configuration> | null = null;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly logger: AppLogger,
    @Optional()
    @Inject(GOOGLE_OIDC_CLIENT_OPTIONS)
    private readonly options?: GoogleOidcClientOptions,
  ) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get('GOOGLE_CLIENT_ID', { infer: true }) &&
        this.config.get('GOOGLE_CLIENT_SECRET', { infer: true }) &&
        this.config.get('GOOGLE_CALLBACK_URL', { infer: true }),
    );
  }

  async discoverConfiguration(): Promise<oidc.Configuration> {
    if (!this.isConfigured()) {
      throw AppException.notFound(ErrorCode.RESOURCE_NOT_FOUND);
    }

    const now = Date.now();
    if (this.cachedConfig && now < this.cachedConfigExpiresAt) {
      return this.cachedConfig;
    }

    if (this.inflightDiscovery) {
      return this.inflightDiscovery;
    }

    const discoveryPromise = this.performDiscovery();
    this.inflightDiscovery = discoveryPromise;

    try {
      const configuration = await discoveryPromise;
      const cacheTtlMs =
        this.options?.discoveryCacheTtlMs ?? OAUTH_DISCOVERY_CACHE_TTL_MS;
      this.cachedConfig = configuration;
      this.cachedConfigExpiresAt = Date.now() + cacheTtlMs;
      return configuration;
    } finally {
      if (this.inflightDiscovery === discoveryPromise) {
        this.inflightDiscovery = null;
      }
    }
  }

  async buildAuthorizationUrl(): Promise<GoogleAuthorizationRequest> {
    const configuration = await this.discoverConfiguration();
    const callbackUrl = this.requireCallbackUrl();

    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();

    const authorizationUrl = oidc.buildAuthorizationUrl(configuration, {
      redirect_uri: callbackUrl,
      scope: GOOGLE_OIDC_SCOPES,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
      prompt: GOOGLE_OIDC_PROMPT,
    });

    return {
      authorizationUrl: authorizationUrl.href,
      state,
      nonce,
      codeVerifier,
    };
  }

  async exchangeAuthorizationCode(
    params: ExchangeAuthorizationCodeParams,
  ): Promise<VerifiedOidcProfile> {
    const configuration = await this.discoverConfiguration();
    const currentUrl = this.buildCallbackUrl(params.rawQuery);

    let tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers;
    try {
      tokens = await oidc.authorizationCodeGrant(configuration, currentUrl, {
        pkceCodeVerifier: params.codeVerifier,
        expectedState: params.expectedState,
        expectedNonce: params.expectedNonce,
        idTokenExpected: true,
      });
    } catch (error) {
      this.logger.securityEvent(
        'auth.oauth_code_exchange_failed',
        {
          provider: OAuthProvider.GOOGLE,
          reason: error instanceof Error ? error.name : 'UnknownError',
        },
        'warn',
      );
      throw AppException.unauthorized(
        ErrorCode.AUTH_OAUTH_FAILED,
        'error.oauth.failed',
      );
    }

    const claims = tokens.claims();
    if (!claims) {
      throw AppException.unauthorized(
        ErrorCode.AUTH_OAUTH_FAILED,
        'error.oauth.failed',
      );
    }

    return this.extractVerifiedProfile(claims);
  }

  private async performDiscovery(): Promise<oidc.Configuration> {
    const clientId = this.config.get('GOOGLE_CLIENT_ID', { infer: true });
    const clientSecret = this.config.get('GOOGLE_CLIENT_SECRET', {
      infer: true,
    });
    if (!clientId || !clientSecret) {
      throw AppException.notFound(ErrorCode.RESOURCE_NOT_FOUND);
    }

    const issuerUrl = new URL(
      this.options?.issuerUrl ?? GOOGLE_OIDC_ISSUER_URL,
    );
    const allowInsecure = this.shouldAllowInsecureRequests();
    const discoveryTimeoutMs = this.config.get('OAUTH_DISCOVERY_TIMEOUT_MS', {
      infer: true,
    });
    const httpTimeoutMs = this.config.get('OAUTH_HTTP_TIMEOUT_MS', {
      infer: true,
    });

    const execute: Array<(config: oidc.Configuration) => void> = [
      oidc.enableNonRepudiationChecks,
      ...(allowInsecure ? [oidc.allowInsecureRequests] : []),
    ];

    try {
      const configuration = await oidc.discovery(
        issuerUrl,
        clientId,
        clientSecret,
        undefined,
        {
          [oidc.customFetch]: this.createTimeoutFetch(discoveryTimeoutMs),
          execute,
        },
      );
      // Subsequent token-endpoint & JWKS requests use OAUTH_HTTP_TIMEOUT_MS with zero retries
      configuration[oidc.customFetch] = this.createTimeoutFetch(httpTimeoutMs);
      return configuration;
    } catch (error) {
      this.logger.securityEvent(
        'auth.oauth_discovery_failed',
        {
          provider: OAuthProvider.GOOGLE,
          reason: error instanceof Error ? error.name : 'UnknownError',
        },
        'error',
      );
      throw AppException.unauthorized(
        ErrorCode.AUTH_OAUTH_FAILED,
        'error.oauth.failed',
      );
    }
  }

  private extractVerifiedProfile(
    claims: oidc.IDToken,
  ): VerifiedOidcProfile {
    const rawSub = claims.sub;
    if (
      typeof rawSub !== 'string' ||
      rawSub.length < 1 ||
      rawSub.length > MAX_SUBJECT_LENGTH
    ) {
      throw AppException.unauthorized(
        ErrorCode.AUTH_OAUTH_FAILED,
        'error.oauth.failed',
      );
    }

    const rawEmail = claims.email;
    if (typeof rawEmail !== 'string' || rawEmail.trim().length === 0) {
      throw AppException.badRequest(
        ErrorCode.AUTH_OAUTH_EMAIL_MISSING,
        'error.oauth.emailMissing',
      );
    }

    if (claims.email_verified !== true) {
      throw AppException.forbidden(
        ErrorCode.AUTH_OAUTH_EMAIL_UNVERIFIED,
        'error.oauth.emailUnverified',
      );
    }

    const normalizedEmail = rawEmail.trim().toLowerCase();
    if (
      normalizedEmail.length > MAX_EMAIL_LENGTH ||
      !EMAIL_FORMAT_PATTERN.test(normalizedEmail)
    ) {
      throw AppException.badRequest(
        ErrorCode.AUTH_OAUTH_EMAIL_MISSING,
        'error.oauth.emailMissing',
      );
    }

    const rawName = claims.name;
    const trimmedName =
      typeof rawName === 'string' ? rawName.trim() : '';
    const displayName =
      trimmedName.length > 0
        ? trimmedName.slice(0, MAX_DISPLAY_NAME_LENGTH)
        : null;

    const rawLocale = claims.locale;
    const locale =
      typeof rawLocale === 'string' &&
      rawLocale.trim().toLowerCase().startsWith('ar')
        ? SupportedLanguage.AR
        : SupportedLanguage.EN;

    return {
      provider: OAuthProvider.GOOGLE,
      providerSubject: rawSub,
      email: normalizedEmail,
      displayName,
      locale,
    };
  }

  private buildCallbackUrl(rawQuery: string): URL {
    const base = new URL(this.requireCallbackUrl());
    const trimmed = rawQuery.trim();
    const querySuffix = trimmed
      ? trimmed.startsWith('?')
        ? trimmed
        : `?${trimmed}`
      : '';
    return new URL(`${base.origin}${base.pathname}${querySuffix}`);
  }

  private requireCallbackUrl(): string {
    const callbackUrl = this.config.get('GOOGLE_CALLBACK_URL', { infer: true });
    if (!callbackUrl) {
      throw AppException.notFound(ErrorCode.RESOURCE_NOT_FOUND);
    }
    return callbackUrl;
  }

  private shouldAllowInsecureRequests(): boolean {
    return (
      Boolean(this.options?.allowInsecureRequests) &&
      Boolean(this.options?.issuerUrl) &&
      this.config.get('NODE_ENV', { infer: true }) === 'test'
    );
  }

  private createTimeoutFetch(timeoutMs: number): oidc.CustomFetch {
    return async (url, options) => {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;
      return fetch(url, {
        ...(options as RequestInit),
        signal,
      });
    };
  }
}
