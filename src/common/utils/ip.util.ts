import { Address6 } from 'ip-address';
import { cleanRawIp } from './trust-proxy.js';

export function cleanIp(rawIp: string): string {
  return cleanRawIp(rawIp);
}

export function normalizeIp(rawIp: string, prefixLength: number = 64): string {
  const ip = cleanIp(rawIp);
  if (!ip.includes(':')) return ip;
  try {
    const subnet = new Address6(`${ip}/${prefixLength}`);
    return `${subnet.startAddress().correctForm()}/${prefixLength}`;
  } catch {
    return ip;
  }
}

export function maskIpAddress(rawIp: string | null): string | null {
  if (!rawIp) return null;
  const withoutMask = rawIp.split('/', 1)[0]?.trim() ?? '';
  const ip = cleanIp(withoutMask);
  if (!ip) return null;

  if (ip.includes(':')) {
    try {
      const subnet = new Address6(`${ip}/64`);
      return `${subnet.startAddress().correctForm()}/64`;
    } catch {
      return null;
    }
  }

  const ipv4Parts = ip.split('.');
  if (
    ipv4Parts.length === 4 &&
    ipv4Parts.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
  ) {
    return `${ipv4Parts[0]}.${ipv4Parts[1]}.${ipv4Parts[2]}.0/24`;
  }

  return null;
}