import type { ConfigService } from '@nestjs/config';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import type { AppLogger } from '@common/logger/logger.service.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import type { EnvConfig } from '@config/env.schema.js';
import { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';
import { MockOidcProvider } from '../../../../test/helpers/mock-oidc-provider.js';
import { GoogleOidcClientService } from './google-oidc-client.service.js';

describe('GoogleOidcClientService (real openid-client v6 + mock OIDC server)', () => {
  const provider = new MockOidcProvider();
  const callbackUrl =
    'http://localhost:3000/api/v1/auth/oauth/google/callback';

  beforeAll(async () => {
    await provider.start();
  });

  afterAll(async () => {
    await provider.stop();
  });

  beforeEach(() => {
    provider.reset();
  });

  function buildService(
    overrides: Partial<Record<keyof EnvConfig, unknown>> = {},
    options: {
      issuerUrl?: string;
      allowInsecureRequests?: boolean;
      discoveryCacheTtlMs?: number;
    } = {},
  ) {
    const envValues: Record<string, unknown> = {
      NODE_ENV: 'test',
      GOOGLE_CLIENT_ID: 'test-google-client-id',
      GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
      GOOGLE_CALLBACK_URL: callbackUrl,
      OAUTH_DISCOVERY_TIMEOUT_MS: 5000,
      OAUTH_HTTP_TIMEOUT_MS: 8000,
      ...overrides,
    };
    const config = {
      get: vi.fn((key: string) => envValues[key]),
    } as unknown as ConfigService<EnvConfig, true>;
    const logger = {
      securityEvent: vi.fn(),
    } as unknown as AppLogger;

    return new GoogleOidcClientService(config, logger, {
      issuerUrl: provider.issuerUrl,
      allowInsecureRequests: true,
      ...options,
    });
  }

  it('caches discovery, deduplicates concurrent discovery calls, and builds PKCE S256 URL with select_account', async () => {
    provider.setDiscoveryBehavior({ delayMs: 40 });
    const service = buildService();

    const [a, b] = await Promise.all([
      service.buildAuthorizationUrl(),
      service.buildAuthorizationUrl(),
    ]);

    expect(provider.discoveryCalls).toBe(1);
    const parsedA = new URL(a.authorizationUrl);
    expect(parsedA.origin).toBe(provider.issuerUrl);
    expect(parsedA.searchParams.get('client_id')).toBe('test-google-client-id');
    expect(parsedA.searchParams.get('redirect_uri')).toBe(callbackUrl);
    expect(parsedA.searchParams.get('scope')).toBe('openid email profile');
    expect(parsedA.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsedA.searchParams.get('code_challenge')).toBeTruthy();
    expect(parsedA.searchParams.get('state')).toBe(a.state);
    expect(parsedA.searchParams.get('nonce')).toBe(a.nonce);
    expect(parsedA.searchParams.get('prompt')).toBe('select_account');
    expect(a.state).not.toBe(b.state);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.codeVerifier).not.toBe(b.codeVerifier);
  });

  it('verifies a valid RS256 ID token, normalizes claims, strips picture/raw tokens, and maps locale', async () => {
    const service = buildService();
    const authReq = await service.buildAuthorizationUrl();
    const longName = `  ${'A'.repeat(120)}  `;
    provider.setNextTokenBehavior({
      claims: {
        nonce: authReq.nonce,
        sub: 'google-user-999',
        email: '  Arabic.User@Example.Test ',
        email_verified: true,
        name: longName,
        locale: 'ar-EG',
        picture: 'https://lh3.googleusercontent.com/should-not-store.png',
      },
    });

    const profile = await service.exchangeAuthorizationCode({
      rawQuery: `?code=auth-code-123&state=${encodeURIComponent(authReq.state)}`,
      codeVerifier: authReq.codeVerifier,
      expectedState: authReq.state,
      expectedNonce: authReq.nonce,
    });

    expect(profile).toEqual({
      provider: OAuthProvider.GOOGLE,
      providerSubject: 'google-user-999',
      email: 'arabic.user@example.test',
      displayName: 'A'.repeat(100),
      locale: SupportedLanguage.AR,
    });
    expect(profile).not.toHaveProperty('picture');
    expect(profile).not.toHaveProperty('avatarUrl');
    expect(profile).not.toHaveProperty('access_token');
    expect(profile).not.toHaveProperty('refresh_token');
    expect(profile).not.toHaveProperty('id_token');
    expect(provider.lastTokenRequest).toMatchObject({
      code: 'auth-code-123',
      codeVerifier: authReq.codeVerifier,
      redirectUri: callbackUrl,
      grantType: 'authorization_code',
    });
  });

  it('rejects invalid RS256 signature, wrong aud, wrong iss, expired exp, mismatched nonce/state, and missing id_token', async () => {
    const service = buildService();
    const authReq = await service.buildAuthorizationUrl();

    // Bad RS256 signature
    provider.setNextTokenBehavior({
      badSignature: true,
      claims: { nonce: authReq.nonce },
    });
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: `code=c1&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_OAUTH_FAILED, status: 401 });

    // Wrong aud
    provider.setNextTokenBehavior({
      claims: { nonce: authReq.nonce, aud: 'wrong-client-id' },
    });
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: `code=c2&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_OAUTH_FAILED, status: 401 });

    // Wrong iss
    provider.setNextTokenBehavior({
      claims: { nonce: authReq.nonce, iss: 'https://evil.example.test' },
    });
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: `code=c3&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_OAUTH_FAILED, status: 401 });

    // Expired exp
    const expired = Math.floor(Date.now() / 1000) - 600;
    provider.setNextTokenBehavior({
      claims: { nonce: authReq.nonce, iat: expired - 60, exp: expired },
    });
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: `code=c4&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_OAUTH_FAILED, status: 401 });

    // Mismatched nonce
    provider.setNextTokenBehavior({
      claims: { nonce: 'different-nonce' },
    });
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: `code=c5&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_OAUTH_FAILED, status: 401 });

    // Mismatched state (fails before hitting token endpoint)
    const tokenCallsBefore = provider.tokenCalls;
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: 'code=c6&state=tampered-state',
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_OAUTH_FAILED, status: 401 });
    expect(provider.tokenCalls).toBe(tokenCallsBefore);

    // Missing id_token
    provider.setNextTokenBehavior({ omitIdToken: true });
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: `code=c7&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_OAUTH_FAILED, status: 401 });
  });

  it('rejects unverified email, missing email, and oversized sub claims', async () => {
    const service = buildService();
    const authReq = await service.buildAuthorizationUrl();

    provider.setNextTokenBehavior({
      claims: { nonce: authReq.nonce, email_verified: false },
    });
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: `code=u1&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_OAUTH_EMAIL_UNVERIFIED,
      status: 403,
    });

    provider.setNextTokenBehavior({
      claims: { nonce: authReq.nonce, email: '' },
    });
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: `code=u2&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_OAUTH_EMAIL_MISSING,
      status: 400,
    });

    provider.setNextTokenBehavior({
      claims: { nonce: authReq.nonce, sub: 'x'.repeat(256) },
    });
    await expect(
      service.exchangeAuthorizationCode({
        rawQuery: `code=u3&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_OAUTH_FAILED,
      status: 401,
    });
  });

  it('enforces discovery and token HTTP timeouts with zero retries and reports unconfigured state', async () => {
    const unconfigured = buildService({ GOOGLE_CLIENT_ID: undefined });
    expect(unconfigured.isConfigured()).toBe(false);
    await expect(unconfigured.buildAuthorizationUrl()).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      status: 404,
    });

    provider.setDiscoveryBehavior({ delayMs: 200 });
    const slowDiscovery = buildService({ OAUTH_DISCOVERY_TIMEOUT_MS: 50 });
    await expect(slowDiscovery.buildAuthorizationUrl()).rejects.toMatchObject({
      code: ErrorCode.AUTH_OAUTH_FAILED,
      status: 401,
    });
    expect(provider.discoveryCalls).toBe(1);

    provider.reset();
    const slowToken = buildService({ OAUTH_HTTP_TIMEOUT_MS: 50 });
    const authReq = await slowToken.buildAuthorizationUrl();
    provider.setNextTokenBehavior({
      delayMs: 200,
      claims: { nonce: authReq.nonce },
    });
    await expect(
      slowToken.exchangeAuthorizationCode({
        rawQuery: `code=slow&state=${authReq.state}`,
        codeVerifier: authReq.codeVerifier,
        expectedState: authReq.state,
        expectedNonce: authReq.nonce,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AUTH_OAUTH_FAILED,
      status: 401,
    });
    expect(provider.tokenCalls).toBe(1);
  });
});
