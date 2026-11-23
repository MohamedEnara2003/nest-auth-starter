export enum SupportedLanguage {
  AR = 'ar',
  EN = 'en',
}

export const DEFAULT_LANGUAGE = SupportedLanguage.EN;


export type TextDirection = 'rtl' | 'ltr';


export const LANGUAGE_DIRECTION_MAP: Record<SupportedLanguage, TextDirection> = {
[SupportedLanguage.AR]: 'rtl',
[SupportedLanguage.EN]: 'ltr',
};


export function getLanguageDirection(lang: SupportedLanguage | string): TextDirection {
  return LANGUAGE_DIRECTION_MAP[lang as SupportedLanguage] || LANGUAGE_DIRECTION_MAP[DEFAULT_LANGUAGE];
}