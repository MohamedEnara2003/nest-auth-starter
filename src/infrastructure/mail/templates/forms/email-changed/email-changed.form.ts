import { buildLayout } from '../../layout/email-layout.util.js';
import { escapeHtml } from '../../utils/html-sanitizer.util.js';
import type {
  SupportedLanguage,
  TextDirection,
} from '@common/types/i18n.type.js';

export interface EmailChangedNoticeTemplatePayload {
  title: string;
  userName: string;
  subtitle: string;
  paragraph: string;
  dir: TextDirection;
  appName: string;
  rightsReservedText: string;
  lang: SupportedLanguage;
}

export const emailChangedNoticeTemplate = (
  payload: EmailChangedNoticeTemplatePayload,
): string => {
  const greeting = payload.userName
    ? `<p>Hi ${escapeHtml(payload.userName)},</p>`
    : '';
  const content = `
    <h2>${escapeHtml(payload.title)}</h2>
    ${greeting}
    <p>${escapeHtml(payload.subtitle)}</p>
    <p>${escapeHtml(payload.paragraph)}</p>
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
