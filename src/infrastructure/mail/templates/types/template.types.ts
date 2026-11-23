import { SupportedLanguage, TextDirection } from '@common/types/i18n.type.js';

export interface OtpTemplatePayload {
  title: string;
  userName: string;
  subtitle: string;
  otpCode: string;
  paragraph: string;
  dir: TextDirection;
  lang: SupportedLanguage;
  appName: string;
  rightsReservedText: string;
  footerText?: string;
}
