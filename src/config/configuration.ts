import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from './env.schema.js';
export type { EnvConfig } from './env.schema.js';

/**
 * Typed accessor for the validated configuration surface.
 *
 * `getOrThrow` is intentional: `env.schema.ts` has already applied every default during
 * boot validation, so a missing key here means the key was never declared — a programming
 * error, not a deployment error. Callers get the exact type from `EnvConfig`.
 */

export function getEnv<K extends keyof EnvConfig>(config: ConfigService, key: K): EnvConfig[K] {
  return config.getOrThrow<EnvConfig[K]>(key as string);
}
