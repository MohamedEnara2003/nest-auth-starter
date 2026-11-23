import { Injectable } from '@nestjs/common';
import { Argon2Service } from './argon2.service.js';
import { PepperService } from './pepper.service.js';
import {
  HashedData,
  HashPurpose,
  RehashableCredential,
} from '../types/hashed-data.types.js';

const PURPOSE = HashPurpose.PASSWORD;

/**
 * Password hashing: Argon2id( HMAC-SHA256(pepper, "password:" + plain) )
 * مطابق لعمود user_credentials.password_hash + pepper_version.
 */

@Injectable()
export class HashingService {
  constructor(
    private readonly pepperService: PepperService,
    private readonly argon2Service: Argon2Service,
  ) {}

  /**
   * 1. HMAC-SHA256 بالـ pepper الحالي
   * 2. Argon2id بـ salt فريد
   * يرجّع الـ hash ورقم الـ pepper version منفصلين (لعمودين في الـ DB)
   */
  async hash(plainText: string): Promise<HashedData> {
    const { hash: preHashed, version } = this.pepperService.hash(PURPOSE, plainText);
    const hash = await this.argon2Service.hash(preHashed.toString('hex'));
    return { hash, pepperVersion: version };
  }

  async verify(
    plainText: string,
    storedHash: string,
    pepperVersion: number,
  ): Promise<boolean> {
    const preHashed = this.pepperService.hashWithVersion(
      PURPOSE,
      plainText,
      pepperVersion,
    );
    if (!preHashed) return false; // الـ pepper version اتشال من الـ env

    return this.argon2Service.verify(storedHash, preHashed.toString('hex'));
  }

    /** Verifies a full credential and reports whether it uses current parameters. */
    async verifyCredential(
      plainText: string,
      credential: RehashableCredential,
    ): Promise<{ valid: boolean; needsRehash: boolean }> {
      const valid = await this.verify(
        plainText,
        credential.passwordHash,
        credential.pepperVersion,
      );
      return {
        valid,
        needsRehash:
          valid && this.needsRehash(credential.passwordHash, credential.pepperVersion),
      };
    }

  /** pepper قديم أو إعدادات Argon2 اتغيّرت */
  needsRehash(storedHash: string, pepperVersion: number): boolean {
    return (
      this.pepperService.needsRehash(pepperVersion) ||
      this.argon2Service.needsRehash(storedHash)
    );
  }
}