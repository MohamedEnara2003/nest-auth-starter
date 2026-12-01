import { SetMetadata } from '@nestjs/common';

export const REQUIRE_CAPTCHA_KEY = 'require_captcha';

export const RequireCaptcha = () => SetMetadata(REQUIRE_CAPTCHA_KEY, true);
