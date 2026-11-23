import {
  resolveFastifyTrustProxy,
  warnIfProductionProxyTrustUnset,
} from './fastify-trust-proxy.js';

describe('Fastify proxy trust configuration', () => {
  it('prefers configured CIDRs', () => {
    expect(
      resolveFastifyTrustProxy({
        NODE_ENV: 'production',
        TRUST_PROXY_CIDRS: '10.0.0.0/8, 192.0.2.10',
      }),
    ).toEqual(['10.0.0.0/8', '192.0.2.10']);
  });

  it('limits proxy trust to the configured hop count', () => {
    const trustProxy = resolveFastifyTrustProxy({
      NODE_ENV: 'production',
      TRUST_PROXY_HOPS: 2,
    });

    if (typeof trustProxy !== 'function') {
      throw new Error('Expected a hop-count trust predicate');
    }

    expect(trustProxy('192.0.2.10', 0)).toBe(true);
    expect(trustProxy('192.0.2.10', 1)).toBe(true);
    expect(trustProxy('192.0.2.10', 2)).toBe(false);
  });

  it('uses loopback trust only outside production when no setting is given', () => {
    expect(resolveFastifyTrustProxy({ NODE_ENV: 'test' })).toEqual([
      '127.0.0.1/32',
      '::1/128',
    ]);
    expect(resolveFastifyTrustProxy({ NODE_ENV: 'production' })).toBe(false);
  });

  it('warns in production only when proxy trust is not configured', () => {
    const logger = { warn: vi.fn() };

    warnIfProductionProxyTrustUnset({ NODE_ENV: 'production' }, logger);
    expect(logger.warn).toHaveBeenCalledOnce();

    warnIfProductionProxyTrustUnset(
      { NODE_ENV: 'production', TRUST_PROXY_HOPS: 1 },
      logger,
    );
    warnIfProductionProxyTrustUnset({ NODE_ENV: 'test' }, logger);
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});
