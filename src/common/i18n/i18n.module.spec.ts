import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { i18nFormatter } from './i18n.module.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function flattenKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const full = prefix ? `${prefix}.${key}` : key;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? flattenKeys(value as Record<string, unknown>, full)
      : [full];
  });
}

describe('i18nFormatter', () => {
  it('interpolates named translation arguments', () => {
    expect(
      i18nFormatter(
        'Please wait {{retryAfter}} seconds.',
        { retryAfter: '12' },
      ),
    ).toBe('Please wait 12 seconds.');
  });

  it('interpolates transformed translation arguments', () => {
    expect(
      i18nFormatter('Hello {__i18n_transform_0}.', {
        __i18n_transform_0: 'World',
      }),
    ).toBe('Hello World.');
  });

  it('maintains exact en/ar key parity across all translation files', () => {
    const i18nRoot = join(__dirname, '../../i18n');
    for (const file of [
      'common.json',
      'error.json',
      'mail.json',
      'response.json',
      'validation.json',
    ]) {
      const enKeys = flattenKeys(
        JSON.parse(readFileSync(join(i18nRoot, 'en', file), 'utf8')) as Record<
          string,
          unknown
        >,
      ).sort();
      const arKeys = flattenKeys(
        JSON.parse(readFileSync(join(i18nRoot, 'ar', file), 'utf8')) as Record<
          string,
          unknown
        >,
      ).sort();
      expect(arKeys, `i18n parity mismatch in ${file}`).toEqual(enKeys);
    }
  });
});
