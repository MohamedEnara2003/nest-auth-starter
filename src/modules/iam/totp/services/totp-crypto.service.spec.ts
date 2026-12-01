import { ConfigService } from '@nestjs/config';
import { Secret, TOTP } from 'otpauth';
import type { EnvConfig } from '@config/env.schema.js';
import { TotpCryptoService } from './totp-crypto.service.js';

function createService(window = 1, issuer = 'NestAuthStarter') {
  const config = {
    get: vi.fn((key: 'TOTP_ISSUER' | 'TOTP_WINDOW') =>
      key === 'TOTP_ISSUER' ? issuer : window,
    ),
  } as unknown as ConfigService<EnvConfig, true>;
  return new TotpCryptoService(config);
}

describe('TotpCryptoService', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('generates 160-bit Base32 secrets, otpauth URIs, and PNG QR data URLs', async () => {
    const service = createService(1, 'Acme Auth');
    const secret = service.generateSecret();

    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(Secret.fromBase32(secret).bytes).toHaveLength(20);

    const uri = service.buildOtpAuthUri(secret, 'user@example.com');
    const parsed = new URL(uri);
    expect(parsed.protocol).toBe('otpauth:');
    expect(parsed.hostname).toBe('totp');
    expect(decodeURIComponent(parsed.pathname)).toContain(
      'Acme Auth:user@example.com',
    );
    expect(parsed.searchParams.get('secret')).toBe(secret);
    expect(parsed.searchParams.get('issuer')).toBe('Acme Auth');
    expect(parsed.searchParams.get('algorithm')).toBe('SHA1');
    expect(parsed.searchParams.get('digits')).toBe('6');
    expect(parsed.searchParams.get('period')).toBe('30');

    const qr = await service.generateQrCodeDataUrl(uri);
    expect(qr).toMatch(/^data:image\/png;base64,/);
  });

  it('verifies official RFC 6238 SHA1 vectors and rejects non-6-digit tokens', () => {
    vi.useFakeTimers();
    const service = createService(0);
    // RFC 6238 Appendix B SHA1 seed: ASCII "12345678901234567890"
    const rfcSecret = new Secret({
      buffer: Uint8Array.from(Buffer.from('12345678901234567890', 'utf8'))
        .buffer,
    }).base32;

    // 6-digit truncations of RFC 6238 SHA1 8-digit vectors:
    // t=59 -> 94287082, t=1111111109 -> 07081804, t=1234567890 -> 89005924
    vi.setSystemTime(59 * 1000);
    expect(service.verifyCode(rfcSecret, '287082')).toBe(1);

    vi.setSystemTime(1111111109 * 1000);
    expect(service.verifyCode(rfcSecret, '081804')).toBe(
      Math.floor(1111111109 / 30),
    );

    vi.setSystemTime(1234567890 * 1000);
    expect(service.verifyCode(rfcSecret, '005924')).toBe(
      Math.floor(1234567890 / 30),
    );

    expect(service.verifyCode(rfcSecret, '00592')).toBeNull();
    expect(service.verifyCode(rfcSecret, '00592a')).toBeNull();
  });

  it('accepts +/-1 step window and rejects +/-2 steps outside the window', () => {
    vi.useFakeTimers();
    const service = createService(1);
    const secret = service.generateSecret();
    const totp = new TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(secret),
    });

    const baseStep = 10_000;
    const baseMs = baseStep * 30_000;
    vi.setSystemTime(baseMs);

    const codeMinus2 = totp.generate({ timestamp: (baseStep - 2) * 30_000 });
    const codeMinus1 = totp.generate({ timestamp: (baseStep - 1) * 30_000 });
    const codeCurrent = totp.generate({ timestamp: baseStep * 30_000 });
    const codePlus1 = totp.generate({ timestamp: (baseStep + 1) * 30_000 });
    const codePlus2 = totp.generate({ timestamp: (baseStep + 2) * 30_000 });

    expect(service.verifyCode(secret, codeMinus2)).toBeNull();
    expect(service.verifyCode(secret, codeMinus1)).toBe(baseStep - 1);
    expect(service.verifyCode(secret, codeCurrent)).toBe(baseStep);
    expect(service.verifyCode(secret, codePlus1)).toBe(baseStep + 1);
    expect(service.verifyCode(secret, codePlus2)).toBeNull();
  });

  it('captures Date.now() once per verifyCode call so a 30s boundary cannot straddle', () => {
    vi.useFakeTimers();
    const service = createService(1);
    const secret = service.generateSecret();
    const totp = new TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(secret),
    });

    const boundaryStep = 5_000;
    const justBeforeBoundaryMs = boundaryStep * 30_000 - 1; // step = boundaryStep - 1
    const atBoundaryMs = boundaryStep * 30_000; // step = boundaryStep
    const tokenAtPrevStep = totp.generate({ timestamp: justBeforeBoundaryMs });

    const nowSpy = vi
      .spyOn(Date, 'now')
      .mockReturnValueOnce(justBeforeBoundaryMs)
      .mockReturnValueOnce(atBoundaryMs);

    const matchedStep = service.verifyCode(secret, tokenAtPrevStep);

    expect(nowSpy).toHaveBeenCalledTimes(1);
    expect(matchedStep).toBe(boundaryStep - 1);
  });
});
