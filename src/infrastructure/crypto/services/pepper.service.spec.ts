import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '@config/env.schema.js';
import { HashPurpose } from '../types/hashed-data.types.js';
import { PepperService } from './pepper.service.js';

describe('PepperService', () => {
  const createService = () => {
    const config = {
      get: vi.fn((key: keyof EnvConfig) => {
        if (key === 'HMAC_PEPPER_CURRENT') return 2;
        if (key === 'HMAC_PEPPERS') {
          return {
            '1': 'pepper-v1-secret-0123456789-0123456789',
            '2': 'pepper-v2-secret-0123456789-0123456789',
          };
        }
        return undefined;
      }),
    } as unknown as ConfigService<EnvConfig, true>;

    return new PepperService(config);
  };

  it('supports HashPurpose.AUDIT_IDENTIFIER with versioned hashPairsForAllVersions', () => {
    const service = createService();
    const pairs = service.hashPairsForAllVersions(
      HashPurpose.AUDIT_IDENTIFIER,
      'user@example.com',
    );

    expect(pairs).toHaveLength(2);
    expect(pairs.map((p) => p.version)).toEqual([1, 2]);
    for (const pair of pairs) {
      expect(pair.hash).toBeInstanceOf(Buffer);
      expect(pair.hash.length).toBe(32);
      expect(
        service.verify(
          HashPurpose.AUDIT_IDENTIFIER,
          'user@example.com',
          pair.hash,
          pair.version,
        ),
      ).toBe(true);
    }

    // Current hash matches version 2 pair and is distinct from LOGIN_IDENTIFIER
    const current = service.hash(
      HashPurpose.AUDIT_IDENTIFIER,
      'user@example.com',
    );
    expect(current.version).toBe(2);
    expect(current.hash.equals(pairs[1].hash)).toBe(true);

    const loginIdHash = service.hash(
      HashPurpose.LOGIN_IDENTIFIER,
      'user@example.com',
    );
    expect(current.hash.equals(loginIdHash.hash)).toBe(false);
  });
});
