import { buildLayout } from '../../layout/email-layout.util.js';
import { escapeHtml } from '../../utils/html-sanitizer.util.js';
import type {
  SupportedLanguage,
  TextDirection,
} from '@common/types/i18n.type.js';

export interface TwoFactorNoticeTemplatePayload {
  title: string;
  userName: string;
  subtitle: string;
  paragraph: string;
  warningText?: string;
  dir: TextDirection;
  appName: string;
  rightsReservedText: string;
  lang: SupportedLanguage;
}

export const twoFactorNoticeTemplate = (
  payload: TwoFactorNoticeTemplatePayload,
): string => {
  const greeting = payload.userName
    ? `<p>Hi ${escapeHtml(payload.userName)},</p>`
    : '';
  const warningBlock = payload.warningText
    ? `<p><strong>${escapeHtml(payload.warningText)}</strong></p>`
    : '';
  const content = `
    <h2>${escapeHtml(payload.title)}</h2>
    ${greeting}
    <p>${escapeHtml(payload.subtitle)}</p>
    <p>${escapeHtml(payload.paragraph)}</p>
    ${warningBlock}
  `;

  return buildLayout({
    title: payload.title,
    content,
    appName: payload.appName,
    dir: payload.dir,
    lang: payload.lang,
    rightsReservedText: payload.rightsReservedText,
  });
};
