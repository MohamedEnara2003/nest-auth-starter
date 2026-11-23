import { FastifyRequest } from 'fastify';
import * as geoip from 'geoip-lite';
import type { IGeoInfo } from '@common/types/geo.model.js';
import { cleanIp } from '@common/utils/ip.util.js';
import { isIpInCidr } from '@common/utils/trust-proxy.js';

const EMPTY_GEO_INFO: IGeoInfo = {
  country: null,
  region: null,
  city: null,
  timezone: null,
  source: 'none',
};

export interface GeoRuntimeConfig {
  enabled: boolean;
  mockIp?: string;
  allowMock: boolean;
}

let geoRuntimeConfig: Readonly<GeoRuntimeConfig> = Object.freeze({
  enabled: true,
  allowMock: false,
});

export function configureGeo(config: GeoRuntimeConfig): void {
  geoRuntimeConfig = Object.freeze({ ...config });
}

function isPrivateIp(ip: string): boolean {
  if (ip === '::1' || ip === '0:0:0:0:0:0:0:1' || ip === '0.0.0.0') {
    return true;
  }

  return (
    isIpInCidr(ip, '127.0.0.0/8') ||
    isIpInCidr(ip, '10.0.0.0/8') ||
    isIpInCidr(ip, '192.168.0.0/16') ||
    isIpInCidr(ip, '172.16.0.0/12') ||
    isIpInCidr(ip, 'fc00::/7') ||
    isIpInCidr(ip, 'fe80::/10')
  );
}

function resolveClientIp(request: FastifyRequest): string {
  const rawIp = cleanIp(request.ip ?? '');
  if (
    (!rawIp || isPrivateIp(rawIp)) &&
    geoRuntimeConfig.allowMock &&
    geoRuntimeConfig.mockIp
  ) {
    return cleanIp(geoRuntimeConfig.mockIp);
  }

  return rawIp;
}

export function extractGeoInfo(request: FastifyRequest): IGeoInfo {
  if (!geoRuntimeConfig.enabled) return EMPTY_GEO_INFO;

  const ip = resolveClientIp(request);
  if (!ip || ip === 'unknown' || isPrivateIp(ip)) return EMPTY_GEO_INFO;

  const location = geoip.lookup(ip);
  if (!location) {
    return { ...EMPTY_GEO_INFO, source: 'geoip-lite' };
  }

  return {
    country: location.country ?? null,
    region: location.region ?? null,
    city: location.city ?? null,
    timezone: location.timezone ?? null,
    source: 'geoip-lite',
  };
}