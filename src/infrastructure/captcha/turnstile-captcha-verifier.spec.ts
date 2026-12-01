import { NoopCaptchaVerifier } from './noop-captcha-verifier.js';
import { TurnstileCaptchaVerifier } from './turnstile-captcha-verifier.js';
import { createCaptchaVerifier } from './captcha.module.js';

describe('CAPTCHA verifiers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('allows requests through the default no-op verifier', async () => {
    await expect(
      new NoopCaptchaVerifier().verify(),
    ).resolves.toBe(true);
    expect(createCaptchaVerifier(undefined)).toBeInstanceOf(
      NoopCaptchaVerifier,
    );
    expect(createCaptchaVerifier('turnstile-secret')).toBeInstanceOf(
      TurnstileCaptchaVerifier,
    );
  });

  it('does not call Turnstile for missing tokens', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const verifier = new TurnstileCaptchaVerifier('turnstile-secret');

    await expect(verifier.verify(undefined)).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the secret, response token, and client IP to Cloudflare', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const verifier = new TurnstileCaptchaVerifier('turnstile-secret');

    await expect(
      verifier.verify('valid-token', '203.0.113.10'),
    ).resolves.toBe(true);

    const [url, options] = fetchMock.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    );
    expect(options.method).toBe('POST');
    expect(options.body).toBeInstanceOf(URLSearchParams);
    expect(options.body).toEqual(
      new URLSearchParams({
        secret: 'turnstile-secret',
        response: 'valid-token',
        remoteip: '203.0.113.10',
      }),
    );
  });

  it('returns false for invalid Turnstile responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: false }),
      }),
    );
    const verifier = new TurnstileCaptchaVerifier('turnstile-secret');

    await expect(verifier.verify('invalid-token')).resolves.toBe(false);
  });

  it('maps provider transport failures to service unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network error')));
    const verifier = new TurnstileCaptchaVerifier('turnstile-secret');

    await expect(verifier.verify('valid-token')).rejects.toMatchObject({
      status: 503,
    });
  });
});
