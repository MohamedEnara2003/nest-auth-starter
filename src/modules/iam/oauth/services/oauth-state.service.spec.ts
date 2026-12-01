import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '@config/env.schema.js';
import type { RedisKeyHasherService } from '@infrastructure/crypto/services/redis-key-hasher.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import type { LuaScript } from '@infrastructure/redis/lua/lua-script.js';
import { PENDING_STATE_SCRIPTS } from '@infrastructure/redis/lua/pending-state.scripts.js';
import type { CacheService } from '@infrastructure/redis/services/cache.service.js';
import { OAuthProvider } from '../enums/oauth-provider.enum.js';
import { OAuthStateService } from './oauth-state.service.js';

describe('OAuthStateService', () => {
  let store: Map<string, unknown>;
  let claims: Map<string, string>;
  let service: OAuthStateService;
  let redisKeyHasher: { digest: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    store = new Map();
    claims = new Map();

    const cache = {
      buildKey: vi.fn((segment: string, ns: string) => `${ns}:${segment}`),
      set: vi.fn(async (segment: string, value: unknown, opts?: { namespace?: string }) => {
        store.set(`${opts?.namespace ?? 'cache'}:${segment}`, value);
      }),
      get: vi.fn(async (segment: string, ns = 'cache') => {
        return store.get(`${ns}:${segment}`) ?? null;
      }),
      del: vi.fn(async (segment: string, ns = 'cache') => {
        store.delete(`${ns}:${segment}`);
      }),
      runScript: vi.fn(
        async (script: LuaScript, keys: string[], args: string[]) => {
          if (script === PENDING_STATE_SCRIPTS.claim) {
            const [stateKey, claimKey] = keys;
            if (!store.has(stateKey) || claims.has(claimKey)) return 0;
            claims.set(claimKey, args[0]);
            return 1;
          }
          if (script === PENDING_STATE_SCRIPTS.release) {
            const [claimKey] = keys;
            if (claims.get(claimKey) === args[0]) {
              claims.delete(claimKey);
              return 1;
            }
            return 0;
          }
          if (script === PENDING_STATE_SCRIPTS.consume) {
            const [stateKey, claimKey] = keys;
            if (claims.get(claimKey) === args[0]) {
              store.delete(stateKey);
              claims.delete(claimKey);
              return 1;
            }
            return 0;
          }
          return 0;
        },
      ),
    } as unknown as CacheService;

    redisKeyHasher = {
      digest: vi.fn((purpose: HashPurpose, value: string) =>
        Buffer.from(`${purpose}:${value}`).subarray(0, 32).toString('hex'),
      ),
    };

    const config = {
      get: vi.fn((key: string) =>
        key === 'OAUTH_STATE_TTL_SECONDS' ? 300 : 60,
      ),
    } as unknown as ConfigService<EnvConfig, true>;

    service = new OAuthStateService(
      cache,
      redisKeyHasher as unknown as RedisKeyHasherService,
      config,
    );
  });

  it('creates, atomically claims, rejects binding mismatch/replay, and consumes tx state', async () => {
    const created = await service.createTxState({
      provider: OAuthProvider.GOOGLE,
      mode: 'link',
      userId: 'user-1',
      state: 'raw-state-1',
      codeVerifier: 'plaintext-pkce-verifier',
      nonce: 'nonce-1',
    });

    expect(redisKeyHasher.digest).toHaveBeenCalledWith(
      HashPurpose.OAUTH_STATE,
      'raw-state-1',
    );

    // Wrong cookie binding fails and releases claim so legitimate browser can still claim
    await expect(
      service.claimTxState('raw-state-1', 'wrong-cookie'),
    ).resolves.toBeNull();
    expect(claims.size).toBe(0);

    const claimed = await service.claimTxState(
      'raw-state-1',
      created.browserBinding,
    );
    expect(claimed).not.toBeNull();
    expect(claimed?.state).toMatchObject({
      provider: OAuthProvider.GOOGLE,
      mode: 'link',
      userId: 'user-1',
      codeVerifier: 'plaintext-pkce-verifier',
      nonce: 'nonce-1',
    });

    // Concurrent claim fails while leased
    await expect(
      service.claimTxState('raw-state-1', created.browserBinding),
    ).resolves.toBeNull();

    // Consume succeeds once; replay after consume fails
    await expect(
      service.consumeTxState('raw-state-1', claimed!.claimId),
    ).resolves.toBe(true);
    await expect(
      service.claimTxState('raw-state-1', created.browserBinding),
    ).resolves.toBeNull();
  });

  it('creates, verifies cookie + user-agent bindings, releases on failure, and consumes handoff once', async () => {
    const created = await service.createHandoff({
      userId: 'user-42',
      provider: OAuthProvider.GOOGLE,
      userAgent: 'Mozilla/5.0 TestBrowser',
    });

    expect(redisKeyHasher.digest).toHaveBeenCalledWith(
      HashPurpose.OAUTH_HANDOFF,
      created.handoffCode,
    );

    // Mismatched cookie or mismatched user-agent returns null and releases claim
    await expect(
      service.claimHandoff(
        created.handoffCode,
        'wrong-binding',
        'Mozilla/5.0 TestBrowser',
      ),
    ).resolves.toBeNull();
    await expect(
      service.claimHandoff(
        created.handoffCode,
        created.handoffBinding,
        'OtherBrowser/1.0',
      ),
    ).resolves.toBeNull();
    expect(claims.size).toBe(0);

    const claimed = await service.claimHandoff(
      created.handoffCode,
      created.handoffBinding,
      'Mozilla/5.0 TestBrowser',
    );
    expect(claimed?.handoff).toMatchObject({
      userId: 'user-42',
      provider: OAuthProvider.GOOGLE,
    });

    // Explicit release allows retry
    await service.releaseHandoff(created.handoffCode, claimed!.claimId);
    const reclaimed = await service.claimHandoff(
      created.handoffCode,
      created.handoffBinding,
      'Mozilla/5.0 TestBrowser',
    );
    expect(reclaimed).not.toBeNull();

    await expect(
      service.consumeHandoff(created.handoffCode, reclaimed!.claimId),
    ).resolves.toBe(true);
    await expect(
      service.claimHandoff(
        created.handoffCode,
        created.handoffBinding,
        'Mozilla/5.0 TestBrowser',
      ),
    ).resolves.toBeNull();
  });
});
