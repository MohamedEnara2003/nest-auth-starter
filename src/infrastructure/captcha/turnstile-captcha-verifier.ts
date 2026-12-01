import { AppException } from '@common/exceptions/app.exception.js';
import type { ICaptchaVerifier } from './captcha-verifier.interface.js';

const TURNSTILE_SITEVERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const VERIFY_TIMEOUT_MS = 3_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class TurnstileCaptchaVerifier implements ICaptchaVerifier {
  constructor(private readonly secretKey: string) {}

  async verify(
    token: string | undefined,
    remoteIp?: string,
  ): Promise<boolean> {
    if (!token || token.length > 2048) return false;

    const form = new URLSearchParams({
      secret: this.secretKey,
      response: token,
    });
    if (remoteIp) form.set('remoteip', remoteIp);

    let response: Response;
    try {
      response = await fetch(TURNSTILE_SITEVERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
    } catch {
      throw AppException.serviceUnavailable();
    }

    if (!response.ok) throw AppException.serviceUnavailable();

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw AppException.serviceUnavailable();
    }

    if (!isRecord(payload) || typeof payload.success !== 'boolean') {
      throw AppException.serviceUnavailable();
    }
    return payload.success;
  }
}
