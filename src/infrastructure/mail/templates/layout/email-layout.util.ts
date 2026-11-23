import {
  DEFAULT_LANGUAGE,
  SupportedLanguage,
  TextDirection,
} from '@common/types/i18n.type.js';
import { escapeHtml } from '../utils/html-sanitizer.util.js';

export interface EmailLayoutOptions {
  title: string;
  content: string;
  appName: string;
  dir?: TextDirection;
  lang?: SupportedLanguage;
  footerText?: string;
  rightsReservedText: string;
}

export const buildLayout = ({
  title,
  content,
  appName,
  dir = 'ltr',
  lang = DEFAULT_LANGUAGE,
  footerText,
  rightsReservedText,
}: EmailLayoutOptions): string => {
  const safeAppName = escapeHtml(appName);
  const safeLang = escapeHtml(lang);
  const safeDir: TextDirection = dir === 'rtl' ? 'rtl' : 'ltr';
  const safeTitle = escapeHtml(title);
  const safeFooter = footerText ? `<p>${escapeHtml(footerText)}</p>` : '';
  const safeRights = escapeHtml(rightsReservedText);

  return `<!DOCTYPE html>
<html lang="${safeLang}" dir="${safeDir}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
  <style>
    body {
      font-family: 'Inter', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      background-color: #f4f7f6;
      margin: 0;
      padding: 0;
      color: #333333;
      direction: ${safeDir};
      text-align: ${safeDir === 'rtl' ? 'right' : 'left'};
    }
    .container {
      max-width: 600px;
      margin: 40px auto;
      background-color: #ffffff;
      border-radius: 12px;
      box-shadow: 0 4px 15px rgba(0, 0, 0, 0.05);
      overflow: hidden;
    }
    .header {
      background-color: #0f172a;
      padding: 30px;
      text-align: center;
    }
    .header h1 {
      color: #ffffff;
      margin: 0;
      font-size: 24px;
      font-weight: 600;
      letter-spacing: 0.5px;
    }
    .content {
      padding: 40px 30px;
      line-height: 1.6;
      font-size: 16px;
    }
    .otp-box {
      background-color: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 20px;
      text-align: center;
      margin: 30px 0;
    }
    .otp-code {
      font-size: 32px;
      font-weight: 700;
      color: #0f172a;
      letter-spacing: 4px;
    }
    .footer {
      background-color: #f8fafc;
      padding: 20px 30px;
      text-align: center;
      font-size: 14px;
      color: #64748b;
      border-top: 1px solid #e2e8f0;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>${safeAppName}</h1>
    </div>
    <div class="content">
      ${content}
    </div>
    <div class="footer">
      ${safeFooter}
      <p>&copy; ${new Date().getFullYear()} ${safeAppName}. ${safeRights}</p>
    </div>
  </div>
</body>
</html>`;
};
