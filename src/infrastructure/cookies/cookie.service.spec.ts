import { ConfigService } from '@nestjs/config';
import type { FastifyReply } from 'fastify';
import { SIGNUP_TOKEN_TTL_SECONDS } from './cookie.constants.js';
import { CookieService } from './cookie.service.js';

describe('CookieService refresh cookie', () => {
  const configValues: Record<string, unknown> = {
    COOKIE_NAME: '__Secure-iam_rt',
    COOKIE_DOMAIN: 'example.test',
    COOKIE_SAME_SITE: 'strict',
    COOKIE_SECURE: true,
    NODE_ENV: 'production',
  };
  const config = {
    get: vi.fn((key: string, defaultValue?: unknown) =>
      key in configValues ? configValues[key] : defaultValue,
    ),
    getOrThrow: vi.fn((key: string) => {
      if (!(key in configValues)) throw new Error(`Missing config: ${key}`);
      return configValues[key];
    }),
  };
  const service = new CookieService(config as unknown as ConfigService);
  const reply = {
    setCookie: vi.fn(),
    clearCookie: vi.fn(),
  } as unknown as FastifyReply;

  beforeEach(() => {
    vi.clearAllMocks();
    configValues.COOKIE_DOMAIN = 'example.test';
    configValues.COOKIE_SAME_SITE = 'strict';
    configValues.COOKIE_SECURE = true;
    configValues.NODE_ENV = 'production';
  });

  it('sets and clears refresh cookies with matching scope and security attributes', () => {
    service.setRefreshToken(
      reply,
      'opaque-refresh-value',
      new Date(Date.now() + 60_000),
    );
    service.clearRefreshToken(reply);

    const setOptions = vi.mocked(reply.setCookie).mock.calls[0][2];
    const clearOptions = vi.mocked(reply.clearCookie).mock.calls[0][1];
    expect(setOptions).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
      domain: 'example.test',
      maxAge: expect.any(Number),
    });
    expect(clearOptions).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
      domain: 'example.test',
    });
    expect(vi.mocked(reply.clearCookie).mock.calls[0][0]).toBe(
      '__Secure-iam_rt',
    );
  });

  it('rejects expired refresh cookies', () => {
    expect(() =>
      service.setRefreshToken(reply, 'opaque-refresh-value', new Date()),
    ).toThrow('Refresh cookie expiry has elapsed');
  });

  it('keeps default cookies HttpOnly when setting and clearing in development', () => {
    configValues.NODE_ENV = 'development';
    configValues.COOKIE_SECURE = false;

    service.set(reply, 'preference', 'value');
    service.clear(reply, 'preference');

    expect(vi.mocked(reply.setCookie).mock.calls[0][2]).toMatchObject({
      httpOnly: true,
      secure: false,
    });
    expect(vi.mocked(reply.clearCookie).mock.calls[0][1]).toMatchObject({
      httpOnly: true,
      secure: false,
    });
  });

  it('sets and clears the __Host signup cookie with enforced attributes', () => {
    configValues.COOKIE_DOMAIN = 'example.test';
    configValues.COOKIE_SECURE = false;
    configValues.NODE_ENV = 'test';

    service.setSignupToken(reply, 'signup-token');
    service.clearSignupToken(reply);

    const setOptions = vi.mocked(reply.setCookie).mock.calls[0][2];
    const clearOptions = vi.mocked(reply.clearCookie).mock.calls[0][1];
    for (const options of [setOptions, clearOptions]) {
      expect(options).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        path: '/',
      });
      expect(options).not.toHaveProperty('domain');
    }
    expect(setOptions?.maxAge).toBe(SIGNUP_TOKEN_TTL_SECONDS);
    expect(vi.mocked(reply.setCookie).mock.calls[0][0]).toBe(
      '__Host-signup_token',
    );
    expect(vi.mocked(reply.clearCookie).mock.calls[0][0]).toBe(
      '__Host-signup_token',
    );
  });

  it('sets, reads, and clears OAuth tx and handoff cookies using API_PREFIX paths', () => {
    configValues.NODE_ENV = 'production';
    configValues.COOKIE_SECURE = true;
    configValues.COOKIE_DOMAIN = 'example.test';
    configValues.OAUTH_STATE_TTL_SECONDS = 300;
    configValues.OAUTH_HANDOFF_TTL_SECONDS = 60;

    service.setOAuthTxCookie(reply, 'tx-binding');
    service.clearOAuthTxCookie(reply);
    service.setOAuthHandoffCookie(reply, 'handoff-binding');
    service.clearOAuthHandoffCookie(reply);

    expect(vi.mocked(reply.setCookie).mock.calls[0]).toEqual([
      '__Secure-oauth_tx',
      'tx-binding',
      {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/api/v1/auth/oauth',
        domain: 'example.test',
        maxAge: 300,
      },
    ]);
    expect(vi.mocked(reply.clearCookie).mock.calls[0]).toEqual([
      '__Secure-oauth_tx',
      {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/api/v1/auth/oauth',
        domain: 'example.test',
      },
    ]);
    expect(vi.mocked(reply.setCookie).mock.calls[1]).toEqual([
      '__Secure-oauth_handoff',
      'handoff-binding',
      {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/api/v1/auth/oauth/exchange',
        domain: 'example.test',
        maxAge: 60,
      },
    ]);
    expect(vi.mocked(reply.clearCookie).mock.calls[1]).toEqual([
      '__Secure-oauth_handoff',
      {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/api/v1/auth/oauth/exchange',
        domain: 'example.test',
      },
    ]);

    expect(
      service.getOAuthTxCookie({
        cookies: { '__Secure-oauth_tx': 'tx-binding' },
      } as never),
    ).toBe('tx-binding');
    expect(
      service.getOAuthHandoffCookie({
        cookies: { '__Secure-oauth_handoff': 'handoff-binding' },
      } as never),
    ).toBe('handoff-binding');

    configValues.NODE_ENV = 'development';
    configValues.COOKIE_SECURE = false;
    configValues.COOKIE_DOMAIN = '';
    vi.clearAllMocks();

    service.setOAuthTxCookie(reply, 'dev-tx');
    service.setOAuthHandoffCookie(reply, 'dev-handoff');
    expect(vi.mocked(reply.setCookie).mock.calls[0][0]).toBe('oauth_tx');
    expect(vi.mocked(reply.setCookie).mock.calls[0][2]).toMatchObject({
      secure: false,
      sameSite: 'lax',
      path: '/api/v1/auth/oauth',
    });
    expect(vi.mocked(reply.setCookie).mock.calls[1][0]).toBe('oauth_handoff');
    expect(vi.mocked(reply.setCookie).mock.calls[1][2]).toMatchObject({
      secure: false,
      sameSite: 'lax',
      path: '/api/v1/auth/oauth/exchange',
    });
  });

  it('namespaces OAuth cookies with COOKIE_PREFIX when customized', () => {
    configValues.NODE_ENV = 'production';
    configValues.COOKIE_SECURE = true;
    configValues.COOKIE_PREFIX = 'acme';
    vi.clearAllMocks();

    service.setOAuthTxCookie(reply, 'tx-val');
    service.setOAuthHandoffCookie(reply, 'handoff-val');
    expect(vi.mocked(reply.setCookie).mock.calls[0][0]).toBe(
      '__Secure-acme_oauth_tx',
    );
    expect(vi.mocked(reply.setCookie).mock.calls[1][0]).toBe(
      '__Secure-acme_oauth_handoff',
    );
  });
});
