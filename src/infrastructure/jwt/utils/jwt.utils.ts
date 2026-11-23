import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import type { JwtAccessTokenPayload } from '../jwt.interface.js';

/** Runtime check: a valid signature does not prove the payload has the shape we expect. */

function isSystemRole(value: unknown): value is SystemRoleEnum {
  return Object.values(SystemRoleEnum).some((role) => role === value);
}

export const isJwtAccessTokenPayload = (value: unknown): value is JwtAccessTokenPayload => {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.sub === 'string' &&
    p.sub.length > 0 &&
    typeof p.sid === 'string' &&
    p.sid.length > 0 &&
    (p.role === undefined || isSystemRole(p.role)) &&
    typeof p.jti === 'string' &&
    p.jti.length > 0 &&
    typeof p.iss === 'string' &&
    p.iss.length > 0 &&
    (typeof p.aud === 'string' ||
      (Array.isArray(p.aud) &&
        p.aud.length > 0 &&
        p.aud.every((audience) => typeof audience === 'string'))) &&
    typeof p.exp === 'number' &&
    Number.isInteger(p.exp) &&
    typeof p.iat === 'number' &&
    Number.isInteger(p.iat) &&
    p.exp > p.iat
  );
}