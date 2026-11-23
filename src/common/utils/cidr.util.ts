import { Address4, Address6 } from 'ip-address';

export function isValidCidr(value: string): boolean {
  const [address, prefix, ...extra] = value.trim().split('/');
  if (!address || extra.length > 0) return false;

  const isIpv6 = address.includes(':');
  if (!(isIpv6 ? Address6.isValid(address) : Address4.isValid(address))) {
    return false;
  }
  if (prefix === undefined) return true;
  if (!/^(0|[1-9]\d*)$/.test(prefix)) return false;

  return Number(prefix) <= (isIpv6 ? 128 : 32);
}
