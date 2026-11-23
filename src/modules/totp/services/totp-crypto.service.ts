import { EnvConfig } from '@config/env.schema.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';

const TOTP_ALGORITHM = 'SHA1';
const TOTP_DIGITS = 6;
const TOTP_PERIOD_SECONDS = 30;
const TOTP_SECRET_BYTES = 20;
const SIX_DIGIT_CODE_PATTERN = /^\d{6}$/;

/**
 * Low-level RFC 6238 TOTP secret/URI/QR generation and verification wrapper
 * around `otpauth` and `qrcode`.
 */
@Injectable()
export class TotpCryptoService {
  private readonly issuer: string;
  private readonly window: number;

  constructor(config: ConfigService<EnvConfig, true>) {
    this.issuer = config.get('TOTP_ISSUER', { infer: true });
    this.window = config.get('TOTP_WINDOW', { infer: true });
  }

  public generateSecret(): string {
    return new Secret({ size: TOTP_SECRET_BYTES }).base32;
  }

  public buildOtpAuthUri(secretBase32: string, accountLabel: string): string {
    return this.createTotp(secretBase32, accountLabel).toString();
  }

  public generateQrCodeDataUrl(otpauthUri: string): Promise<string> {
    return QRCode.toDataURL(otpauthUri, { errorCorrectionLevel: 'M' });
  }

  /**
   * Validates a 6-digit TOTP token against a single captured `Date.now()` timestamp
   * so delta and step calculation never straddle a 30-second boundary.
   * Returns the exact matched time step, or null if invalid.
   */
  public verifyCode(secretBase32: string, code: string): number | null {
    if (!SIX_DIGIT_CODE_PATTERN.test(code)) {
      return null;
    }

    const now = Date.now();
    const totp = this.createTotp(secretBase32);
    const delta = totp.validate({
      token: code,
      window: this.window,
      timestamp: now,
    });
    if (delta === null) {
      return null;
    }

    const currentStep = Math.floor(now / 1000 / TOTP_PERIOD_SECONDS);
    return currentStep + delta;
  }

  private createTotp(secretBase32: string, accountLabel?: string): TOTP {
    return new TOTP({
      issuer: this.issuer,
      ...(accountLabel ? { label: accountLabel } : {}),
      algorithm: TOTP_ALGORITHM,
      digits: TOTP_DIGITS,
      period: TOTP_PERIOD_SECONDS,
      secret: Secret.fromBase32(secretBase32),
    });
  }
}
