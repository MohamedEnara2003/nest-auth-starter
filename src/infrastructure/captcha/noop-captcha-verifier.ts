import type { ICaptchaVerifier } from './captcha-verifier.interface.js';

export class NoopCaptchaVerifier implements ICaptchaVerifier {
  async verify(): Promise<boolean> {
    return true;
  }
}
