import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import type { ConfigService } from '@nestjs/config';
import { createHmac, generateKeyPairSync, sign as signJwt } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { CustomJwtService } from './custom-jwt.service.js';

describe('CustomJwtService', () => {
  function makeKeyPair() {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    return {
      privatePem: privateKey
        .export({ type: 'pkcs8', format: 'pem' })
        .toString(),
      publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    };
  }
  const { privatePem, publicPem } = makeKeyPair();
  const jwtService = new JwtService({
    privateKey: privatePem,
    publicKey: publicPem,
    signOptions: {
      algorithm: 'RS256',
      issuer: 'test-issuer',
      audience: 'test-audience',
      expiresIn: 600,
      keyid: 'test-kid',
    },
    verifyOptions: {
      algorithms: ['RS256'],
      issuer: 'test-issuer',
      audience: 'test-audience',
    },
  });
  function makeService(
    currentPublicKey = publicPem,
    currentKid = 'test-kid',
    previousPublicKeys = '{}',
  ) {
    const config = {
      getOrThrow: vi.fn(
        (key: string) =>
          ({
            JWT_KID: currentKid,
            JWT_PUBLIC_KEY_PEM: currentPublicKey,
            JWT_PREVIOUS_PUBLIC_KEYS: previousPublicKeys,
            JWT_ISSUER: 'test-issuer',
            JWT_AUDIENCE: 'test-audience',
          })[key],
      ),
    } as unknown as ConfigService;
    return new CustomJwtService(jwtService, config as never);
  }
  const service = makeService();

  const expectTokenError = async (
    token: string,
    code: ErrorCode,
    targetService: CustomJwtService = service,
  ) => {
    const error = await targetService
      .verifyAccessToken(token)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppException);
    if (!(error instanceof AppException)) {
      throw new Error('Expected an AppException');
    }
    expect(Object.values(ErrorCode)).toContain(error.code);
    expect(error.code).toBe(code);
  };

  function makeToken(
    payload: Record<string, unknown>,
    header: Record<string, unknown> = {
      alg: 'RS256',
      typ: 'JWT',
      kid: 'test-kid',
    },
    signingKey = privatePem,
  ): string {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const input = `${encode(header)}.${encode(payload)}`;
    let signature = '';

    if (header.alg === 'RS256') {
      signature = signJwt(
        'RSA-SHA256',
        Buffer.from(input),
        signingKey,
      ).toString('base64url');
    } else if (header.alg === 'HS256') {
      signature = createHmac('sha256', signingKey)
        .update(input)
        .digest('base64url');
    }

    return `${input}.${signature}`;
  }

  function validPayload(overrides: Record<string, unknown> = {}) {
    return {
      sub: 'user-id',
      sid: 'session-id',
      jti: 'token-id',
      iss: 'test-issuer',
      aud: 'test-audience',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
      ...overrides,
    };
  }

  it('issues an access token with only the expected application and registered claims', async () => {
    const result = await service.issueAccessToken({
      userId: 'user-id',
      sessionId: 'session-id',
      role: SystemRoleEnum.USER,
    });

    const payload = await service.verifyAccessToken(result.token);

    expect(payload).toMatchObject({
      sub: 'user-id',
      sid: 'session-id',
      role: SystemRoleEnum.USER,
      iss: 'test-issuer',
      aud: 'test-audience',
    });
    expect(Object.keys(payload).sort()).toEqual(
      ['aud', 'exp', 'iat', 'iss', 'jti', 'role', 'sid', 'sub'].sort(),
    );
    expect(result.expiresAt).toEqual(new Date(payload.exp * 1000));
  });

  it('accepts legacy access tokens without a role claim', async () => {
    await expect(
      service.verifyAccessToken(makeToken(validPayload())),
    ).resolves.toMatchObject({ sub: 'user-id', sid: 'session-id' });
  });

  it('rejects a token with an unknown role claim', async () => {
    await expectTokenError(
      makeToken(validPayload({ role: 'owner' })),
      ErrorCode.AUTH_TOKEN_INVALID,
    );
  });

  it('rejects a signed token missing required claims', async () => {
    for (const claim of ['sub', 'sid', 'jti'] as const) {
      const payload = validPayload();
      delete payload[claim];
      await expectTokenError(
        makeToken(payload),
        ErrorCode.AUTH_TOKEN_INVALID,
      );
    }
  });

  it('rejects unsigned and HS256 tokens, including one signed with the public key', async () => {
    const payload = validPayload();
    const unsigned = makeToken(payload, {
      alg: 'none',
      typ: 'JWT',
      kid: 'test-kid',
    });
    const hmac = makeToken(
      payload,
      { alg: 'HS256', typ: 'JWT', kid: 'test-kid' },
      publicPem,
    );

    await expectTokenError(unsigned, ErrorCode.AUTH_TOKEN_INVALID);
    await expectTokenError(hmac, ErrorCode.AUTH_TOKEN_INVALID);
  });

  it('rejects tokens with missing or unknown key ids', async () => {
    const payload = validPayload();
    const missingKid = makeToken(payload, { alg: 'RS256', typ: 'JWT' });
    const unknownKid = makeToken(payload, {
      alg: 'RS256',
      typ: 'JWT',
      kid: 'unknown-kid',
    });

    await expectTokenError(missingKid, ErrorCode.AUTH_TOKEN_INVALID);
    await expectTokenError(unknownKid, ErrorCode.AUTH_TOKEN_INVALID);
  });

  it('rejects tokens with the wrong issuer or audience', async () => {
    await expectTokenError(
      makeToken(validPayload({ iss: 'wrong-issuer' })),
      ErrorCode.AUTH_TOKEN_INVALID,
    );
    await expectTokenError(
      makeToken(validPayload({ aud: 'wrong-audience' })),
      ErrorCode.AUTH_TOKEN_INVALID,
    );
  });

  it('rejects expired and payload-tampered tokens', async () => {
    const expired = makeToken(
      validPayload({ exp: Math.floor(Date.now() / 1000) - 1 }),
    );
    const token = makeToken(validPayload());
    const [header, , signature] = token.split('.');
    const changedPayload = Buffer.from(
      JSON.stringify(validPayload({ sub: 'different-user' })),
    ).toString('base64url');
    const tampered = `${header}.${changedPayload}.${signature}`;

    await expectTokenError(expired, ErrorCode.AUTH_TOKEN_EXPIRED);
    await expectTokenError(tampered, ErrorCode.AUTH_TOKEN_INVALID);
  });

  it('verifies tokens signed by a previous key and rejects that key after removal', async () => {
    const previous = makeKeyPair();
    const previousToken = makeToken(
      validPayload(),
      { alg: 'RS256', typ: 'JWT', kid: 'previous-kid' },
      previous.privatePem,
    );
    const rotatedService = makeService(
      publicPem,
      'test-kid',
      JSON.stringify({ 'previous-kid': previous.publicPem }),
    );

    await expect(
      rotatedService.verifyAccessToken(previousToken),
    ).resolves.toMatchObject({ sub: 'user-id', sid: 'session-id' });
    await expectTokenError(previousToken, ErrorCode.AUTH_TOKEN_INVALID);
  });

  it('rejects tokens whose lifetime exceeds 600 seconds', async () => {
    const issuedAt = Math.floor(Date.now() / 1000);
    await expectTokenError(
      makeToken(validPayload({ iat: issuedAt, exp: issuedAt + 601 })),
      ErrorCode.AUTH_TOKEN_INVALID,
    );
  });

  it('rejects tokens issued more than 30 seconds in the future', async () => {
    // +60 rather than +31 so a second boundary between signing and verifying
    // cannot make the token look acceptable.
    const issuedAt = Math.floor(Date.now() / 1000) + 60;
    await expectTokenError(
      makeToken(validPayload({ iat: issuedAt, exp: issuedAt + 600 })),
      ErrorCode.AUTH_TOKEN_INVALID,
    );
  });

  it('merges optional AUTH_CLAIMS_CONTRIBUTOR claims without allowing reserved claim overwrite', async () => {
    const config = {
      getOrThrow: vi.fn((key: string) =>
        key === 'JWT_KID' ? 'test-kid' : publicPem,
      ),
    } as unknown as ConfigService;
    const contributedService = new CustomJwtService(jwtService, config as never, {
      contributeClaims: vi.fn(async () => ({
        tenantId: 'org-99',
        sub: 'attacker-override',
        sid: 'attacker-sid',
        role: SystemRoleEnum.SUPER_ADMIN,
      })),
    });

    const issued = await contributedService.issueAccessToken({
      userId: 'user-id',
      sessionId: 'session-id',
      role: SystemRoleEnum.USER,
    });
    const decoded = jwtService.decode(issued.token) as Record<string, unknown>;
    expect(decoded).toMatchObject({
      sub: 'user-id',
      sid: 'session-id',
      role: SystemRoleEnum.USER,
      tenantId: 'org-99',
    });
  });
});
