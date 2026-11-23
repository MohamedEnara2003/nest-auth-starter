import { EnvConfig } from '@config/env.schema.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { HashPurpose, PepperHash } from '../types/hashed-data.types.js';

const HMAC_ALGORITHM = 'sha256';



@Injectable()
export class PepperService {

  private readonly peppers: ReadonlyMap<number, Buffer>;
  readonly currentVersion: number;

  constructor(config: ConfigService<EnvConfig, true>) {
    this.currentVersion = config.get('HMAC_PEPPER_CURRENT', { infer: true });

    this.peppers = new Map(
      Object.entries(config.get('HMAC_PEPPERS', { infer: true })).map(
        ([version, secret]) => [Number(version), Buffer.from(secret, 'utf8')],
      ),
    );
  }

  /** hash بالـ current version (للـ insert / rotation) */
  public hash(purpose: HashPurpose, value: string): PepperHash {
    return {
      hash: this.hmac(purpose, value, this.currentVersion),
      version: this.currentVersion,
    };
  }

  /** hash بـ version معيّن (للمقارنة مع صف قديم). null لو الـ version اتشال */
  public hashWithVersion(
    purpose: HashPurpose,
    value: string,
    version: number,
  ): Buffer | null {
    return this.peppers.has(version) ? this.hmac(purpose, value, version) : null;
  }

  /** Computes digests across all currently configured pepper versions for lookup. */
  public hashForAllVersions(purpose: HashPurpose, value: string): Buffer[] {
    return Array.from(this.peppers.keys(), (version) =>
      this.hmac(purpose, value, version),
    );
  }

  /** Computes versioned digest pairs across all currently configured pepper versions. */
  public hashPairsForAllVersions(
    purpose: HashPurpose,
    value: string,
  ): PepperHash[] {
    return Array.from(this.peppers.keys(), (version) => ({
      hash: this.hmac(purpose, value, version),
      version,
    }));
  }

  public verify(
    purpose: HashPurpose,
    value: string,
    expected: Buffer,
    version: number,
  ): boolean {
    const actual = this.hashWithVersion(purpose, value, version);
    return (
      actual !== null &&
      actual.length === expected.length &&
      timingSafeEqual(actual, expected)
    );
  }

  public needsRehash(version: number): boolean {
    return version !== this.currentVersion;
  }

  private hmac(purpose: HashPurpose, value: string, version: number): Buffer {
    const key = this.peppers.get(version);
    if (!key) throw new Error(`Unknown pepper version ${version}`); // internal invariant
    return createHmac(HMAC_ALGORITHM, key)
      .update(purpose)
      .update(':')
      .update(value)
      .digest();
  }
}