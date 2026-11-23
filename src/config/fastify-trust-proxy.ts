import type { FastifyServerOptions } from 'fastify';
import type { EnvConfig } from './env.schema.js';

type ProxyTrustConfig = Pick<
  EnvConfig,
  'NODE_ENV' | 'TRUST_PROXY_CIDRS' | 'TRUST_PROXY_HOPS'
>;

export function resolveFastifyTrustProxy(
  env: ProxyTrustConfig,
): FastifyServerOptions['trustProxy'] {
  const cidrs =
    env.TRUST_PROXY_CIDRS?.split(',')
      .map((cidr) => cidr.trim())
      .filter(Boolean) ?? [];
  if (cidrs.length > 0) return cidrs;

  const hops = env.TRUST_PROXY_HOPS;
  if (hops !== undefined && hops > 0) {
    return (_address: string, hop: number): boolean => hop < hops;
  }

  if (env.NODE_ENV !== 'production') {
    return ['127.0.0.1/32', '::1/128'];
  }

  return false;
}

export function warnIfProductionProxyTrustUnset(
  env: ProxyTrustConfig,
  logger: { warn(message: string): void },
): void {
  const hasCidrs = env.TRUST_PROXY_CIDRS
    ?.split(',')
    .some((cidr) => cidr.trim().length > 0);
  if (
    env.NODE_ENV === 'production' &&
    env.TRUST_PROXY_HOPS === undefined &&
    !hasCidrs
  ) {
    logger.warn(
      'Neither TRUST_PROXY_CIDRS nor TRUST_PROXY_HOPS is set; forwarded proxy headers are not trusted.',
    );
  }
}
