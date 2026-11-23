import { SupportedLanguage } from '@common/types/i18n.type.js';
import { otpEmailTemplate } from './otp.form.js';

describe('otpEmailTemplate', () => {
  it('passes dynamic app and rights-reserved text to the email layout', () => {
    const html = otpEmailTemplate({
      title: 'Verify email',
      userName: 'A User',
      subtitle: 'Welcome to Example & Company.',
      otpCode: '123456',
      paragraph: 'Expires soon.',
      dir: 'rtl',
      lang: SupportedLanguage.AR,
      appName: 'Example & Company',
      rightsReservedText: 'All rights reserved.',
    });

    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain('<h1>Example &amp; Company</h1>');
    expect(html).toContain('&copy;');
    expect(html).toContain('Example &amp; Company. All rights reserved.');
  });
});
