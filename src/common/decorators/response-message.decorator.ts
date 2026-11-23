import { SetMetadata } from '@nestjs/common';
import type { I18nPath } from '@common/i18n/generated/i18n.generated.js';

export const RESPONSE_MESSAGE_KEY = 'response:message';
export const SKIP_RESPONSE_WRAP_KEY = 'response:skip';

export interface ResponseMessageMeta {
  key: I18nPath;
  args?: Record<string, unknown>;
}

export const ResponseMessage = (
  key: I18nPath,
  args?: Record<string, unknown>,
) => SetMetadata(RESPONSE_MESSAGE_KEY, { key, args });

export const SkipResponseWrap = () => SetMetadata(SKIP_RESPONSE_WRAP_KEY, true);
