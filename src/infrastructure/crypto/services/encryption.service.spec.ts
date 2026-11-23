import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import type { EnvConfig } from '@config/env.schema.js';
import { EncryptionService } from './encryption.service.js';

function createConfig(overrides: {
  TOTP_ENCRYPTION_KEYS: Record<string, string>;
  TOTP_ENCRYPTION_KEY_CURRENT: number;
}): ConfigService<EnvConfig, true> {
  return {
    get: vi.fn((key: keyof typeof overrides) => overrides[key]),
  } as unknown as ConfigService<EnvConfig, true>;
}

describe('EncryptionService', () => {
  const keyV1Hex = randomBytes(32).toString('hex');
  const keyV2Base64 = randomBytes(32).toString('base64');

  it('encrypts and decrypts a secret round-trip with userId-bound AAD', () => {
    const service = new EncryptionService(
      createConfig({
        TOTP_ENCRYPTION_KEYS: { '1': keyV1Hex },
        TOTP_ENCRYPTION_KEY_CURRENT: 1,
      }),
    );

    const encrypted = service.encrypt('JBSWY3DPEHPK3PXP', 'user-1');

    expect(encrypted.keyVersion).toBe(1);
    expect(encrypted.ciphertext.length).toBeGreaterThanOrEqual(44);
    expect(
      service.decrypt(encrypted.ciphertext, encrypted.keyVersion, 'user-1').toString('utf8'),
    ).toBe('JBSWY3DPEHPK3PXP');
  });

  it('produces distinct IVs and ciphertexts across calls for the same input', () => {
    const service = new EncryptionService(
      createConfig({
        TOTP_ENCRYPTION_KEYS: { '1': keyV1Hex },
        TOTP_ENCRYPTION_KEY_CURRENT: 1,
      }),
    );

    const first = service.encrypt('JBSWY3DPEHPK3PXP', 'user-1');
    const second = service.encrypt('JBSWY3DPEHPK3PXP', 'user-1');

    expect(first.ciphertext.subarray(0, 12).equals(second.ciphertext.subarray(0, 12))).toBe(false);
    expect(first.ciphertext.equals(second.ciphertext)).toBe(false);
  });

  it('supports multi-version decryption and reports needsReencryption', () => {
    const legacyService = new EncryptionService(
      createConfig({
        TOTP_ENCRYPTION_KEYS: { '1': keyV1Hex },
        TOTP_ENCRYPTION_KEY_CURRENT: 1,
      }),
    );
    const rotatedService = new EncryptionService(
      createConfig({
        TOTP_ENCRYPTION_KEYS: { '1': keyV1Hex, '2': keyV2Base64 },
        TOTP_ENCRYPTION_KEY_CURRENT: 2,
      }),
    );

    const encryptedWithV1 = legacyService.encrypt('SECRET-V1', 'user-1');
    expect(
      rotatedService
        .decrypt(encryptedWithV1.ciphertext, encryptedWithV1.keyVersion, 'user-1')
        .toString('utf8'),
    ).toBe('SECRET-V1');
    expect(rotatedService.needsReencryption(1)).toBe(true);
    expect(rotatedService.needsReencryption(2)).toBe(false);
  });

  it('rejects tampered ciphertext, tampered auth tag, wrong userId AAD, and unknown key versions', () => {
    const service = new EncryptionService(
      createConfig({
        TOTP_ENCRYPTION_KEYS: { '1': keyV1Hex },
        TOTP_ENCRYPTION_KEY_CURRENT: 1,
      }),
    );

    const { ciphertext, keyVersion } = service.encrypt('JBSWY3DPEHPK3PXP', 'user-1');

    const tamperedCiphertext = Buffer.from(ciphertext);
    tamperedCiphertext[tamperedCiphertext.length - 1] ^= 0xff;
    expect(() => service.decrypt(tamperedCiphertext, keyVersion, 'user-1')).toThrow();

    const tamperedTag = Buffer.from(ciphertext);
    tamperedTag[12] ^= 0xff;
    expect(() => service.decrypt(tamperedTag, keyVersion, 'user-1')).toThrow();

    expect(() => service.decrypt(ciphertext, keyVersion, 'user-2')).toThrow();
    expect(() => service.decrypt(ciphertext, 99, 'user-1')).toThrow(
      'Unknown encryption key version 99',
    );
    expect(() => service.decrypt(ciphertext.subarray(0, 20), keyVersion, 'user-1')).toThrow(
      'Encrypted payload is malformed or truncated',
    );
  });
});

