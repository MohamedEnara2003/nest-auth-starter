import { buildLayout } from '../../layout/email-layout.util.js';
import { OtpTemplatePayload } from '../../types/template.types.js';
import { escapeHtml } from '../../utils/html-sanitizer.util.js';

export const otpEmailTemplate = (payload: OtpTemplatePayload): string => {
  const safeTitle = escapeHtml(payload.title);
  const safeName = escapeHtml(payload.userName);
  const safeSubtitle = escapeHtml(payload.subtitle);
  const safeCode = escapeHtml(payload.otpCode);
  const safeParagraph = escapeHtml(payload.paragraph);

  const content = `
    <h2>${safeTitle}</h2>
    <p>Hi ${safeName},</p>
    <p>${safeSubtitle}</p>
    <div class="otp-box">
      <div class="otp-code">${safeCode}</div>
    </div>
    <p>${safeParagraph}</p>
  `;

  return buildLayout({
    title: payload.title,
    content,
    appName: payload.appName,
    dir: payload.dir,
    lang: payload.lang,
    footerText: payload.footerText,
    rightsReservedText: payload.rightsReservedText,
  });
};
