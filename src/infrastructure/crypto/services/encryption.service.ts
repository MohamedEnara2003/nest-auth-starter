import { EnvConfig, parseTotpEncryptionKey } from '@config/env.schema.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export interface EncryptedSecret {
  ciphertext: Buffer;
  keyVersion: number;
}

/**
 * Authenticated AES-256-GCM symmetric encryption with versioned keys and
 * user-bound AAD for secrets stored at rest (e.g. TOTP shared secrets).
 */
@Injectable()
export class EncryptionService {
  private readonly keys: ReadonlyMap<number, Buffer>;
  readonly currentVersion: number;

  constructor(config: ConfigService<EnvConfig, true>) {
    this.currentVersion = config.get('TOTP_ENCRYPTION_KEY_CURRENT', {
      infer: true,
    });

    this.keys = new Map(
      Object.entries(config.get('TOTP_ENCRYPTION_KEYS', { infer: true })).map(
        ([version, encodedKey]) => {
          const decoded = parseTotpEncryptionKey(encodedKey);
          if (!decoded) {
            throw new Error(`Invalid TOTP encryption key for version ${version}`);
          }
          return [Number(version), decoded];
        },
      ),
    );
  }

  /** Encrypts plaintext using the current key version and userId-bound AAD. */
  public encrypt(plaintext: string | Buffer, userId: string): EncryptedSecret {
    const key = this.keys.get(this.currentVersion);
    if (!key) {
      throw new Error(`Unknown encryption key version ${this.currentVersion}`);
    }

    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH,
    });
    cipher.setAAD(this.buildAad(userId));

    const input = Buffer.isBuffer(plaintext)
      ? plaintext
      : Buffer.from(plaintext, 'utf8');
    const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      ciphertext: Buffer.concat([iv, authTag, encrypted]),
      keyVersion: this.currentVersion,
    };
  }

  /** Decrypts ciphertext produced by encrypt() and verifies the GCM auth tag and AAD. */
  public decrypt(
    payload: Buffer,
    keyVersion: number,
    userId: string,
  ): Buffer {
    const key = this.keys.get(keyVersion);
    if (!key) {
      throw new Error(`Unknown encryption key version ${keyVersion}`);
    }
    if (payload.length < IV_LENGTH + AUTH_TAG_LENGTH + 1) {
      throw new Error('Encrypted payload is malformed or truncated');
    }

    const iv = payload.subarray(0, IV_LENGTH);
    const authTag = payload.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
    const ciphertext = payload.subarray(IV_LENGTH + AUTH_TAG_LENGTH);

    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH,
    });
    decipher.setAAD(this.buildAad(userId));
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  public needsReencryption(keyVersion: number): boolean {
    return keyVersion !== this.currentVersion;
  }

  private buildAad(userId: string): Buffer {
    return Buffer.from(`totp:${userId}`, 'utf8');
  }
}
