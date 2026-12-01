import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvConfig } from '@config/env.schema.js';
import { CaptchaGuard } from './captcha.guard.js';
import {
  CAPTCHA_VERIFIER,
  type ICaptchaVerifier,
} from './captcha-verifier.interface.js';
import { NoopCaptchaVerifier } from './noop-captcha-verifier.js';
import { TurnstileCaptchaVerifier } from './turnstile-captcha-verifier.js';

export function createCaptchaVerifier(
  secret: string | undefined,
): ICaptchaVerifier {
  return secret
    ? new TurnstileCaptchaVerifier(secret)
    : new NoopCaptchaVerifier();
}

@Module({
  providers: [
    {
      provide: CAPTCHA_VERIFIER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => {
        const secret = config.get('TURNSTILE_SECRET_KEY', { infer: true });
        return createCaptchaVerifier(secret);
      },
    },
    CaptchaGuard,
  ],
  exports: [CAPTCHA_VERIFIER, CaptchaGuard],
})
export class CaptchaModule {}
