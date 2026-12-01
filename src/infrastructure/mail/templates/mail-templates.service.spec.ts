import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { I18nService } from 'nestjs-i18n';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import type { I18nTranslations } from '@common/i18n/generated/i18n.generated.js';
import { MailTemplatesService } from './mail-templates.service.js';

const enMail = JSON.parse(
  readFileSync(join(process.cwd(), 'src/i18n/en/mail.json'), 'utf8'),
) as Record<string, unknown>;
const arMail = JSON.parse(
  readFileSync(join(process.cwd(), 'src/i18n/ar/mail.json'), 'utf8'),
) as Record<string, unknown>;

function lookup(dict: Record<string, unknown>, path: string): string {
  const parts = path.replace(/^mail\./, '').split('.');
  let current: unknown = dict;
  for (const part of parts) {
    current = (current as Record<string, unknown>)[part];
  }
  return String(current);
}

describe('MailTemplatesService two-factor notices', () => {
  const i18n = {
    t: vi.fn(
      (
        key: string,
        opts?: { lang?: string; args?: Record<string, string | number> },
      ) => {
        const dict = opts?.lang === 'ar' ? arMail : enMail;
        let text = lookup(dict, key);
        for (const [argKey, argVal] of Object.entries(opts?.args ?? {})) {
          text = text.replaceAll(`{${argKey}}`, String(argVal));
        }
        return text;
      },
    ),
  } as unknown as I18nService<I18nTranslations>;

  const config = {
    get: vi.fn().mockReturnValue('NestAuthStarter'),
  } as unknown as ConfigService;

  const service = new MailTemplatesService(i18n, config);

  it.each([SupportedLanguage.EN, SupportedLanguage.AR] as const)(
    'renders enabled, disabled, and legacy_reset variants in %s',
    async (lang) => {
      const dict = lang === 'ar' ? arMail : enMail;
      const expectedDir = lang === 'ar' ? 'rtl' : 'ltr';

      for (const [variant, section] of [
        ['enabled', 'ENABLED'],
        ['disabled', 'DISABLED'],
        ['legacy_reset', 'LEGACY_RESET'],
      ] as const) {
        const result = await service.prepareTwoFactorNoticePayload(
          'Alex',
          variant,
          undefined,
          lang,
        );
        expect(result.subject).toBe(
          lookup(dict, `mail.TWO_FACTOR_NOTICE.${section}.SUBJECT`),
        );
        expect(result.htmlContent).toContain(`dir="${expectedDir}"`);
        expect(result.htmlContent).toContain(
          lookup(dict, `mail.TWO_FACTOR_NOTICE.${section}.TITLE`),
        );
      }
    },
  );

  it.each([SupportedLanguage.EN, SupportedLanguage.AR] as const)(
    'includes low-code warning when remainingCodesCount <= 2 and omits it when > 2 (%s)',
    async (lang) => {
      const low = await service.prepareTwoFactorNoticePayload(
        'Alex',
        'recovery_used',
        2,
        lang,
      );
      const healthy = await service.prepareTwoFactorNoticePayload(
        'Alex',
        'recovery_used',
        3,
        lang,
      );

      expect(low.htmlContent).toContain('2');
      expect(low.htmlContent).toContain('<strong>');
      expect(healthy.htmlContent).toContain('3');
      expect(healthy.htmlContent).not.toContain('<strong>');
    },
  );

  it.each([SupportedLanguage.EN, SupportedLanguage.AR] as const)(
    'renders OAuth linked and unlinked security notices in %s',
    async (lang) => {
      const dict = lang === 'ar' ? arMail : enMail;
      const expectedDir = lang === 'ar' ? 'rtl' : 'ltr';

      for (const [variant, section] of [
        ['linked', 'LINKED'],
        ['unlinked', 'UNLINKED'],
      ] as const) {
        const result = await service.prepareOAuthNoticePayload(
          'Alex',
          'Google',
          variant,
          lang,
        );
        expect(result.subject).toBe(
          lookup(dict, `mail.OAUTH_NOTICE.${section}.SUBJECT`),
        );
        expect(result.htmlContent).toContain(`dir="${expectedDir}"`);
        expect(result.htmlContent).toContain('Google');
        expect(result.htmlContent).toContain(
          lookup(dict, `mail.OAUTH_NOTICE.${section}.TITLE`),
        );
      }
    },
  );
});
