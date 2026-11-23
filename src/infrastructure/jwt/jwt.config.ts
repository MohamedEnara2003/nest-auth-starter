import type { EnvConfig } from '@config/env.schema.js';
import type { ConfigService } from '@nestjs/config';
import type { JwtModuleOptions } from '@nestjs/jwt';
import { JWT_ACCESS_TTL_SECONDS, JWT_ALGORITHM } from './jwt.constants.js';

/**
 * JwtModule options built from the Zod-validated env (single source of truth).
 * Secret, algorithm, issuer, audience and expiry live here, in ONE place:
 * CustomJwtService only passes per-token values (jti).
 */
export function buildJwtModuleOptions(
  config: ConfigService<EnvConfig, true>,
): JwtModuleOptions {
  const issuer = config.getOrThrow('JWT_ISSUER', { infer: true });
  const audience = config.getOrThrow('JWT_AUDIENCE', { infer: true });
  const privateKey = config.getOrThrow('JWT_PRIVATE_KEY_PEM', { infer: true });
  const publicKey = config.getOrThrow('JWT_PUBLIC_KEY_PEM', { infer: true });
  const kid = config.getOrThrow('JWT_KID', { infer: true });

  return {
    privateKey,
    publicKey,
    signOptions: {
      algorithm: JWT_ALGORITHM,
      issuer,
      audience,
      expiresIn: JWT_ACCESS_TTL_SECONDS,
      keyid: kid,
    },
    verifyOptions: {
      algorithms: [JWT_ALGORITHM], // pins the algorithm: blocks alg=none / alg-confusion
      issuer,
      audience,
    },
  };
}
