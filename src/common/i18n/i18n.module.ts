import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  AcceptLanguageResolver,
  I18nModule,
} from 'nestjs-i18n';
import type { Formatter } from 'nestjs-i18n';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LANGUAGE } from '@common/types/i18n.type.js';
import { CustomI18nService } from './custom-i18n.service.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const i18nFormatter: Formatter = (template, ...args) => {
  const values = Object.assign(
    {},
    ...args.filter(
      (arg): arg is Record<string, string> =>
        typeof arg === 'object' && arg !== null,
    ),
  );

  return template.replace(
    /\{\{\s*([^{}]+?)\s*\}\}|\{(__i18n_transform_\d+)\}/g,
    (placeholder, expression: string | undefined, transformedKey: string | undefined) => {
      const key = transformedKey ?? expression?.trim();
      if (!key) return placeholder;

      const value = values[key];
      return value === undefined ? placeholder : String(value);
    },
  );
};

@Module({
  imports: [
    I18nModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        fallbackLanguage: DEFAULT_LANGUAGE,
        formatter: i18nFormatter,
        loaderOptions: {
          path: join(__dirname, '../../i18n/'),
          watch: configService.get('NODE_ENV') !== 'production',
        },
      }),
      resolvers: [
      { use: AcceptLanguageResolver, options: { matchType: 'strict-loose' } },
      ],
      inject: [ConfigService],
    }),
  ],
  providers: [CustomI18nService],
  exports: [CustomI18nService],
})
export class AppI18nModule {}