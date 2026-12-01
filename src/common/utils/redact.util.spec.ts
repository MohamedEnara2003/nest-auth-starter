import { isSensitiveKey, redactString, redactValue } from './redact.util.js';

describe('redact.util', () => {
  it('detects sensitive keys across casing and separators while preserving safe keys', () => {
    expect(isSensitiveKey('accessToken')).toBe(true);
    expect(isSensitiveKey('refresh_token_hash')).toBe(true);
    expect(isSensitiveKey('password-hash')).toBe(true);
    expect(isSensitiveKey('otp_code')).toBe(true);
    expect(isSensitiveKey('verificationCode')).toBe(true);
    expect(isSensitiveKey('apiKey')).toBe(true);
    expect(isSensitiveKey('private_key')).toBe(true);
    expect(isSensitiveKey('secretKey')).toBe(true);
    expect(isSensitiveKey('codeVerifier')).toBe(true);
    expect(isSensitiveKey('handoffCode')).toBe(true);
    expect(isSensitiveKey('recoveryCodes')).toBe(true);

    expect(isSensitiveKey('statusCode')).toBe(false);
    expect(isSensitiveKey('status_code')).toBe(false);
    expect(isSensitiveKey('errorCode')).toBe(false);
    expect(isSensitiveKey('kid')).toBe(false);
    expect(isSensitiveKey('keyId')).toBe(false);
    expect(isSensitiveKey('remainingCodesCount')).toBe(false);
    expect(isSensitiveKey('attemptCount')).toBe(false);
    expect(isSensitiveKey('provider')).toBe(false);
    expect(isSensitiveKey('revokeReason')).toBe(false);
  });

  it('redacts Bearer tokens, JWTs, otpauth URIs, and sensitive query/key-value assignments', () => {
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig_part';
    const raw =
      `Authorization: Bearer my-secret.tok+1== ` +
      `https://app.test/cb?code=auth-code&state=st-1&id_token=idt&nonce=n1 ` +
      `otpauth://totp/App:u@e.com?secret=BASE32 ${jwt}`;

    const redacted = redactString(raw);
    expect(redacted).toContain('Bearer ***REDACTED***');
    expect(redacted).toContain('code=***REDACTED***');
    expect(redacted).toContain('state=***REDACTED***');
    expect(redacted).toContain('id_token=***REDACTED***');
    expect(redacted).toContain('nonce=***REDACTED***');
    expect(redacted).toContain('otpauth://***REDACTED***');
    expect(redacted).not.toContain('my-secret');
    expect(redacted).not.toContain('auth-code');
    expect(redacted).not.toContain('st-1');
    expect(redacted).not.toContain('BASE32');
    expect(redacted).not.toContain(jwt);
  });

  it('recursively redacts objects, arrays, and handles primitives safely', () => {
    expect(redactValue(null)).toBeNull();
    expect(redactValue(undefined)).toBeUndefined();
    expect(redactValue(42)).toBe(42);
    expect(redactValue(true)).toBe(true);
    expect(redactValue('Bearer abc123')).toBe('Bearer ***REDACTED***');

    expect(
      redactValue({
        password: 'plain',
        nested: [{ secretKey: 'sk', ok: 'Bearer tok' }],
        count: 3,
      }),
    ).toEqual({
      password: '***REDACTED***',
      nested: [{ secretKey: '***REDACTED***', ok: 'Bearer ***REDACTED***' }],
      count: 3,
    });
  });

  it('handles circular objects, dates, and buffers', () => {
    const circular: Record<string, unknown> = { name: 'sample' };
    circular.self = circular;

    expect(
      redactValue({
        circular,
        date: new Date('2026-01-01T00:00:00.000Z'),
        buffer: Buffer.from('secret'),
      }),
    ).toEqual({
      circular: { name: 'sample', self: '[Circular]' },
      date: '2026-01-01T00:00:00.000Z',
      buffer: '***REDACTED_BUFFER***',
    });
  });
});
