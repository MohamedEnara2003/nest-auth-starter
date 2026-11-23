import {
  createSign,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockOidcTokenBehavior {
  claims?: Record<string, unknown>;
  omitIdToken?: boolean;
  badSignature?: boolean;
  delayMs?: number;
  statusCode?: number;
  errorBody?: Record<string, unknown>;
}

export interface MockOidcDiscoveryBehavior {
  delayMs?: number;
  statusCode?: number;
}

export interface RecordedTokenRequest {
  code: string | null;
  codeVerifier: string | null;
  redirectUri: string | null;
  grantType: string | null;
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function signRs256Jwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: KeyObject,
): string {
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  const signature = createSign('RSA-SHA256')
    .update(signingInput)
    .end()
    .sign(privateKey)
    .toString('base64url');
  return `${signingInput}.${signature}`;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class MockOidcProvider {
  private readonly primaryKeys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  private readonly rogueKeys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  private readonly kid = 'mock-google-kid-1';
  private server: Server | null = null;
  private baseUrl = '';

  public discoveryCalls = 0;
  public jwksCalls = 0;
  public tokenCalls = 0;
  public lastTokenRequest: RecordedTokenRequest | null = null;

  private discoveryBehavior: MockOidcDiscoveryBehavior = {};
  private nextTokenBehavior: MockOidcTokenBehavior | null = null;

  async start(): Promise<string> {
    if (this.server) return this.baseUrl;

    this.server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });

    const address = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${address.port}`;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const toClose = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      toClose.close(() => resolve());
    });
  }

  get issuerUrl(): string {
    return this.baseUrl;
  }

  reset(): void {
    this.discoveryCalls = 0;
    this.jwksCalls = 0;
    this.tokenCalls = 0;
    this.lastTokenRequest = null;
    this.discoveryBehavior = {};
    this.nextTokenBehavior = null;
  }

  setDiscoveryBehavior(behavior: MockOidcDiscoveryBehavior): void {
    this.discoveryBehavior = behavior;
  }

  setNextTokenBehavior(behavior: MockOidcTokenBehavior): void {
    this.nextTokenBehavior = behavior;
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const pathname = new URL(req.url ?? '/', this.baseUrl).pathname;

    if (pathname === '/.well-known/openid-configuration') {
      this.discoveryCalls += 1;
      if (this.discoveryBehavior.delayMs) {
        await this.delay(this.discoveryBehavior.delayMs);
      }
      if (this.discoveryBehavior.statusCode) {
        this.writeJson(res, this.discoveryBehavior.statusCode, {
          error: 'discovery_failed',
        });
        return;
      }

      this.writeJson(res, 200, {
        issuer: this.baseUrl,
        authorization_endpoint: `${this.baseUrl}/auth`,
        token_endpoint: `${this.baseUrl}/token`,
        jwks_uri: `${this.baseUrl}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'email', 'profile'],
        token_endpoint_auth_methods_supported: [
          'client_secret_basic',
          'client_secret_post',
        ],
        code_challenge_methods_supported: ['S256'],
      });
      return;
    }

    if (pathname === '/jwks') {
      this.jwksCalls += 1;
      const publicJwk = this.primaryKeys.publicKey.export({ format: 'jwk' });
      this.writeJson(res, 200, {
        keys: [
          {
            ...publicJwk,
            kid: this.kid,
            use: 'sig',
            alg: 'RS256',
          },
        ],
      });
      return;
    }

    if (pathname === '/token' && req.method === 'POST') {
      this.tokenCalls += 1;
      const behavior = this.nextTokenBehavior ?? {};
      this.nextTokenBehavior = null;

      const rawBody = await readBody(req);
      const params = new URLSearchParams(rawBody);
      this.lastTokenRequest = {
        code: params.get('code'),
        codeVerifier: params.get('code_verifier'),
        redirectUri: params.get('redirect_uri'),
        grantType: params.get('grant_type'),
      };

      if (behavior.delayMs) {
        await this.delay(behavior.delayMs);
      }
      if (behavior.statusCode && behavior.statusCode >= 400) {
        this.writeJson(
          res,
          behavior.statusCode,
          behavior.errorBody ?? { error: 'invalid_grant' },
        );
        return;
      }

      const nowSeconds = Math.floor(Date.now() / 1000);
      const payload: Record<string, unknown> = {
        iss: this.baseUrl,
        aud: 'test-google-client-id',
        sub: 'google-sub-123456',
        email: 'Alice.OAuth@Example.Test',
        email_verified: true,
        name: 'Alice OAuth',
        picture: 'https://lh3.googleusercontent.com/tracking-avatar.png',
        locale: 'en-US',
        iat: nowSeconds,
        exp: nowSeconds + 3600,
        ...behavior.claims,
      };

      const signingKey = behavior.badSignature
        ? this.rogueKeys.privateKey
        : this.primaryKeys.privateKey;
      const idToken = signRs256Jwt(
        { alg: 'RS256', typ: 'JWT', kid: this.kid },
        payload,
        signingKey,
      );

      this.writeJson(res, 200, {
        access_token: 'mock-google-access-token',
        refresh_token: 'mock-google-refresh-token',
        token_type: 'Bearer',
        expires_in: 3600,
        ...(behavior.omitIdToken ? {} : { id_token: idToken }),
      });
      return;
    }

    this.writeJson(res, 404, { error: 'not_found' });
  }

  private writeJson(
    res: ServerResponse,
    statusCode: number,
    body: unknown,
  ): void {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(statusCode, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
