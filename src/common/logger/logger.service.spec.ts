import { AppLogger } from './logger.service.js';

describe('AppLogger sensitive fields', () => {
  it('redacts sensitive keys regardless of casing', () => {
    const output: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    const logger = new AppLogger();

    logger.log('test', {
      accessToken: 'access',
      refresh_token: 'refresh',
      refreshTokenHash: 'refresh-hash',
      refresh_token_hash: 'refresh-underscored-hash',
      'refresh-token': 'refresh-hyphenated',
      passwordHash: 'password',
      privateKey: 'private',
      APIKEY: 'api',
      signupToken: 'signup',
      nested: {
        authorization_header: 'authorization',
        data: [{ otp_code: 'otp' }, { ordinary: 'visible' }],
      },
      ordinary: 'visible',
    });

    const entry = JSON.parse(output.join('')) as Record<string, unknown>;
    expect(entry).toMatchObject({
      accessToken: '***REDACTED***',
      refresh_token: '***REDACTED***',
      refreshTokenHash: '***REDACTED***',
      refresh_token_hash: '***REDACTED***',
      'refresh-token': '***REDACTED***',
      passwordHash: '***REDACTED***',
      privateKey: '***REDACTED***',
      APIKEY: '***REDACTED***',
      signupToken: '***REDACTED***',
      nested: {
        authorization_header: '***REDACTED***',
        data: [{ otp_code: '***REDACTED***' }, { ordinary: 'visible' }],
      },
      ordinary: 'visible',
    });
    write.mockRestore();
  });

  it('redacts short names only when they are exact or compounded', () => {
    const output: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    const logger = new AppLogger();

    logger.log('test', {
      code: 'secret-code',
      key: 'secret-key',
      otpCode: 'one-time-code',
      verificationCode: 'verification-code',
      apiKey: 'api-key',
      privateKey: 'private-key',
      secretKey: 'secret-key',
      statusCode: 200,
      errorCode: 'AUTH_INVALID_CREDENTIALS',
      kid: 'key-id',
      keyId: 'key-id',
      status_code: 201,
      error_code: 'RATE_LIMITED',
      KID: 'upper-key-id',
      keyIdentifier: 'key-identifier',
      postalCode: 'not-a-secret',
      monkey: 'not-a-secret',
    });

    const entry = JSON.parse(output.join('')) as Record<string, unknown>;
    expect(entry).toMatchObject({
      code: 'secret-code',
      key: 'secret-key',
      otpCode: '***REDACTED***',
      verificationCode: '***REDACTED***',
      apiKey: '***REDACTED***',
      privateKey: '***REDACTED***',
      secretKey: '***REDACTED***',
      statusCode: 200,
      errorCode: 'AUTH_INVALID_CREDENTIALS',
      kid: 'key-id',
      keyId: 'key-id',
      status_code: 201,
      error_code: 'RATE_LIMITED',
      KID: 'upper-key-id',
      keyIdentifier: 'key-identifier',
      postalCode: 'not-a-secret',
      monkey: 'not-a-secret',
    });
    write.mockRestore();
  });

  it('emits security events at the requested level', () => {
    const stderr: string[] = [];
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      stderr.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const logger = new AppLogger();

    logger.securityEvent(
      'auth.revocation_fence_failed',
      { sessionId: 'session-1', attempts: 3 },
      'error',
    );

    const entry = JSON.parse(stderr.join('')) as Record<string, unknown>;
    expect(entry).toMatchObject({
      level: 'error',
      event: 'auth.revocation_fence_failed',
      sessionId: 'session-1',
      attempts: 3,
    });
    write.mockRestore();
  });

  it('redacts embedded bearer tokens, assignments, and JWTs in strings', () => {
    const output: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    const logger = new AppLogger();
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.signature';

    logger.log(
      `Bearer bearer-secret token=token-secret password=pwd-secret ${jwt}`,
    );

    const outputText = output.join('');
    expect(outputText).toContain('Bearer ***REDACTED***');
    expect(outputText).toContain('token=***REDACTED***');
    expect(outputText).toContain('password=***REDACTED***');
    expect(outputText).toContain('***REDACTED***');
    expect(outputText).not.toContain('bearer-secret');
    expect(outputText).not.toContain('token-secret');
    expect(outputText).not.toContain('pwd-secret');
    expect(outputText).not.toContain(jwt);
    write.mockRestore();
  });

  it('updates the context for transient consumers', () => {
    const output: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    const logger = new AppLogger();
    logger.setContext('AuthService');

    logger.log('contextual event');

    expect(JSON.parse(output.join(''))).toMatchObject({
      context: 'AuthService',
      message: 'contextual event',
    });
    write.mockRestore();
  });

  it('redacts TOTP provisioning URIs, QR data URLs, and recovery codes', () => {
    const output: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    const logger = new AppLogger();

    logger.log(
      'Provisioning otpauth://totp/App:user@example.com?secret=JBSWY3DPEHPK3PXP',
      {
        otpauthUri: 'otpauth://totp/App:user@example.com?secret=JBSWY3DPEHPK3PXP',
        qrCodeDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANS',
        recoveryCode: 'ABCD-EFGH-JKMN-PQRS',
        recoveryCodes: ['1234-5678-9ABC-DEFG'],
        remainingCodesCount: 9,
      },
    );

    const outputText = output.join('');
    const entry = JSON.parse(outputText) as Record<string, unknown>;
    expect(entry).toMatchObject({
      otpauthUri: '***REDACTED***',
      qrCodeDataUrl: '***REDACTED***',
      recoveryCode: '***REDACTED***',
      recoveryCodes: '***REDACTED***',
      remainingCodesCount: 9,
    });
    expect(entry.message).toBe('Provisioning otpauth://***REDACTED***');
    expect(outputText).not.toContain('JBSWY3DPEHPK3PXP');
    expect(outputText).not.toContain('ABCD-EFGH-JKMN-PQRS');
    expect(outputText).not.toContain('1234-5678-9ABC-DEFG');
    expect(outputText).not.toContain('iVBORw0KGgoAAAANS');
    write.mockRestore();
  });

  it('redacts OAuth secrets and query parameters in messages and string context fields', () => {
    const output: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    const logger = new AppLogger();

    logger.log(
      'Callback hit /api/v1/auth/oauth/google/callback?code=4/secret-auth-code&state=secret-state-1&id_token=secret-id-tok',
      {
        codeVerifier: 'pkce-verifier-secret',
        nonce: 'oidc-nonce-secret',
        handoffCode: 'handoff-secret',
        oauthCode: 'oauth-code-secret',
        callbackUrl:
          'https://app.example.test/api/v1/auth/oauth/google/callback?code=inline-code&state=inline-state&id_token=inline-id-token',
      },
    );

    const outputText = output.join('');
    const entry = JSON.parse(outputText) as Record<string, unknown>;
    expect(entry).toMatchObject({
      codeVerifier: '***REDACTED***',
      nonce: '***REDACTED***',
      handoffCode: '***REDACTED***',
      oauthCode: '***REDACTED***',
      callbackUrl:
        'https://app.example.test/api/v1/auth/oauth/google/callback?code=***REDACTED***&state=***REDACTED***&id_token=***REDACTED***',
    });
    expect(entry.message).toBe(
      'Callback hit /api/v1/auth/oauth/google/callback?code=***REDACTED***&state=***REDACTED***&id_token=***REDACTED***',
    );
    expect(outputText).not.toContain('secret-auth-code');
    expect(outputText).not.toContain('secret-state-1');
    expect(outputText).not.toContain('secret-id-tok');
    expect(outputText).not.toContain('pkce-verifier-secret');
    expect(outputText).not.toContain('oidc-nonce-secret');
    expect(outputText).not.toContain('handoff-secret');
    expect(outputText).not.toContain('oauth-code-secret');
    expect(outputText).not.toContain('inline-code');
    expect(outputText).not.toContain('inline-state');
    expect(outputText).not.toContain('inline-id-token');
    write.mockRestore();
  });
});
