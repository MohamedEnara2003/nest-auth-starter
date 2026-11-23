import type { Path } from 'nestjs-i18n';
import type common from '@i18n/en/common.json';
import type error from '@i18n/en/error.json';
import type mail from '@i18n/en/mail.json';
import type response from '@i18n/en/response.json';
import type validation from '@i18n/en/validation.json';

export interface I18nTranslations {
  common: typeof common;
  error: typeof error;
  mail: typeof mail;
  response: typeof response;
  validation: typeof validation;
}

export type I18nPath = Path<I18nTranslations>;
