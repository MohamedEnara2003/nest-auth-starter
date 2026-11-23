import { Address4, Address6 } from 'ip-address';

const IPV4_MAPPED_PREFIX = '::ffff:';

export function cleanRawIp(rawIp: string): string {
  const ip = rawIp.trim().replace(/%.*$/, '').toLowerCase();
  if (ip === '::1') return '127.0.0.1';
  if (ip.startsWith(IPV4_MAPPED_PREFIX) && ip.includes('.')) {
    return ip.slice(IPV4_MAPPED_PREFIX.length);
  }
  return ip;
}

/**
 * Checks whether `ip` falls inside `cidr` (supports IPv4 and IPv6 CIDRs or single IPs).
 */
export function isIpInCidr(rawIp: string, rawCidr: string): boolean {
  const ip = cleanRawIp(rawIp);
  const cidr = rawCidr.trim().toLowerCase();
  if (!ip || !cidr) return false;

  try {
    if (ip.includes(':')) {
      if (!cidr.includes(':')) return false;
      const addr = new Address6(ip);
      const subnet = new Address6(cidr.includes('/') ? cidr : `${cidr}/128`);
      return addr.isInSubnet(subnet);
    }

    if (cidr.includes(':')) return false;
    const addr = new Address4(ip);
    const subnet = new Address4(cidr.includes('/') ? cidr : `${cidr}/32`);
    return addr.isInSubnet(subnet);
  } catch {
    return false;
  }
}

export function isTrustedProxyIp(rawIp: string, cidrs: string[]): boolean {
  return cidrs.some((cidr) => isIpInCidr(rawIp, cidr));
}

