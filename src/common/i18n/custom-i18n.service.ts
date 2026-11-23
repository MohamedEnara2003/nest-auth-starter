import { DEFAULT_LANGUAGE, SupportedLanguage } from '@common/types/i18n.type.js';
import {  Injectable } from '@nestjs/common';
import { I18nContext, I18nService, TranslateOptions } from 'nestjs-i18n';
import { I18nPath, I18nTranslations } from './generated/i18n.generated.js';

@Injectable()
export class CustomI18nService {
  constructor(private readonly i18n: I18nService<I18nTranslations>) {}

  t(
    key: I18nPath,
    options?: TranslateOptions,
  ): Promise<string> {
    const lang = (
      options?.lang ??
      I18nContext.current()?.lang ??
      DEFAULT_LANGUAGE
    ) as SupportedLanguage;

    return this.i18n.t(key, { ...options, lang });
  }
}
