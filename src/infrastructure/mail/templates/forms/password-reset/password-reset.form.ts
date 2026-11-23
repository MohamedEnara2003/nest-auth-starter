import { buildLayout } from '../../layout/email-layout.util.js';
import { escapeHtml } from '../../utils/html-sanitizer.util.js';
import type {
  SupportedLanguage,
  TextDirection,
} from '@common/types/i18n.type.js';

export interface PasswordResetTemplatePayload {
  title: string;
  userName: string;
  subtitle: string;
  paragraph: string;
  resetUrl: string;
  linkText: string;
  dir: TextDirection;
  appName: string;
  rightsReservedText: string;
  lang: SupportedLanguage;
}

export const passwordResetEmailTemplate = (
  payload: PasswordResetTemplatePayload,
): string => {
  const content = `
    <h2>${escapeHtml(payload.title)}</h2>
    <p>Hi ${escapeHtml(payload.userName)},</p>
    <p>${escapeHtml(payload.subtitle)}</p>
    <p>${escapeHtml(payload.paragraph)}</p>
    <p><a href="${escapeHtml(payload.resetUrl)}">${escapeHtml(payload.linkText)}</a></p>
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
