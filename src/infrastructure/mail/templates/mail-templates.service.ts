import {
  I18nPath,
  I18nTranslations,
} from '@common/i18n/generated/i18n.generated.js';

import { Injectable } from '@nestjs/common';
import { I18nContext, I18nService } from 'nestjs-i18n';
import { otpEmailTemplate } from './forms/otp/otp.form.js';
import { passwordResetEmailTemplate } from './forms/password-reset/password-reset.form.js';
import type { PasswordResetTemplatePayload } from './forms/password-reset/password-reset.form.js';
import { emailChangedNoticeTemplate } from './forms/email-changed/email-changed.form.js';
import type { EmailChangedNoticeTemplatePayload } from './forms/email-changed/email-changed.form.js';
import { twoFactorNoticeTemplate } from './forms/two-factor-notice/two-factor-notice.form.js';
import type { TwoFactorNoticeTemplatePayload } from './forms/two-factor-notice/two-factor-notice.form.js';
import { oauthNoticeTemplate } from './forms/oauth-notice/oauth-notice.form.js';
import type { OAuthNoticeTemplatePayload } from './forms/oauth-notice/oauth-notice.form.js';
import type {
  EmailChangedNoticeVariant,
  OAuthNoticeVariant,
  TwoFactorNoticeVariant,
} from '../types/mail.types.js';
import { OtpTemplatePayload } from './types/template.types.js';
import {
  DEFAULT_LANGUAGE,
  getLanguageDirection,
  SupportedLanguage,
} from '@common/types/i18n.type.js';
import { ConfigService } from '@nestjs/config';
import { OTPTypeEnum } from '@common/enums/otp-type.enum.js';

@Injectable()
export class MailTemplatesService {
  private readonly appName: string;

  constructor(
    private readonly i18n: I18nService<I18nTranslations>,
    private readonly configService: ConfigService,
  ) {
    this.appName = this.configService.get<string>('APP_NAME', 'App');
  }

  public prepareOtpPayload(
    userName: string,
    otpCode: string,
    type: OTPTypeEnum,
    lang?: SupportedLanguage,
  ) {
    const titleKey: I18nPath = `mail.OTP.${type}.TITLE`;
    const subtitleKey: I18nPath = `mail.OTP.${type}.SUBTITLE`;
    const paragraphKey: I18nPath = `mail.OTP.${type}.PARAGRAPH`;
    const subjectKey: I18nPath = `mail.OTP.${type}.SUBJECT`;

    const langValue = (lang ||
      I18nContext.current()?.lang ||
      DEFAULT_LANGUAGE) as SupportedLanguage;

    return this.buildPayload(
      {
        title: titleKey,
        subtitle: subtitleKey,
        paragraph: paragraphKey,
        subject: subjectKey,
      },
      langValue,
      userName,
      otpCode,
    );
  }

  /** Notification for signup start on an already-registered address. */
  public prepareAccountExistsPayload(
    userName: string,
    lang?: SupportedLanguage,
  ) {
    const langValue = (lang ||
      I18nContext.current()?.lang ||
      DEFAULT_LANGUAGE) as SupportedLanguage;

    return this.buildPayload(
      {
        title: 'mail.OTP.AccountExists.TITLE',
        subtitle: 'mail.OTP.AccountExists.SUBTITLE',
        paragraph: 'mail.OTP.AccountExists.PARAGRAPH',
        subject: 'mail.OTP.AccountExists.SUBJECT',
      },
      langValue,
      userName,
    );
  }

  public async preparePasswordResetPayload(
    userName: string,
    resetUrl: string,
    lang?: SupportedLanguage,
  ) {
    const langValue = (lang ||
      I18nContext.current()?.lang ||
      DEFAULT_LANGUAGE) as SupportedLanguage;
    const keys = {
      title: 'mail.PASSWORD_RESET.TITLE',
      subtitle: 'mail.PASSWORD_RESET.SUBTITLE',
      paragraph: 'mail.PASSWORD_RESET.PARAGRAPH',
      subject: 'mail.PASSWORD_RESET.SUBJECT',
      linkText: 'mail.PASSWORD_RESET.LINK_TEXT',
    } satisfies Record<string, I18nPath>;
    const [title, subtitle, paragraph, subject, linkText, rightsReservedText] =
      await Promise.all([
        this.i18n.t(keys.title, { lang: langValue }),
        this.i18n.t(keys.subtitle, { lang: langValue }),
        this.i18n.t(keys.paragraph, { lang: langValue }),
        this.i18n.t(keys.subject, { lang: langValue }),
        this.i18n.t(keys.linkText, { lang: langValue }),
        this.i18n.t('mail.RIGHTS_RESERVED', { lang: langValue }),
      ]);

    const payload: PasswordResetTemplatePayload = {
      title: String(title),
      userName,
      subtitle: String(subtitle),
      paragraph: String(paragraph),
      resetUrl,
      linkText: String(linkText),
      dir: getLanguageDirection(langValue),
      appName: this.appName,
      rightsReservedText: String(rightsReservedText),
      lang: langValue,
    };
    return {
      htmlContent: passwordResetEmailTemplate(payload),
      subject: String(subject),
    };
  }

  public async prepareEmailChangedNoticePayload(
    userName: string,
    variant: EmailChangedNoticeVariant,
    lang?: SupportedLanguage,
  ) {
    const langValue = (lang ||
      I18nContext.current()?.lang ||
      DEFAULT_LANGUAGE) as SupportedLanguage;
    const section = variant === 'old' ? 'OLD' : 'NEW';
    const keys = {
      title: `mail.EMAIL_CHANGED_NOTICE.${section}.TITLE`,
      subtitle: `mail.EMAIL_CHANGED_NOTICE.${section}.SUBTITLE`,
      paragraph: `mail.EMAIL_CHANGED_NOTICE.${section}.PARAGRAPH`,
      subject: `mail.EMAIL_CHANGED_NOTICE.${section}.SUBJECT`,
    } satisfies Record<string, I18nPath>;
    const [title, subtitle, paragraph, subject, rightsReservedText] =
      await Promise.all([
        this.i18n.t(keys.title, { lang: langValue }),
        this.i18n.t(keys.subtitle, {
          lang: langValue,
          args: { appName: this.appName },
        }),
        this.i18n.t(keys.paragraph, { lang: langValue }),
        this.i18n.t(keys.subject, { lang: langValue }),
        this.i18n.t('mail.RIGHTS_RESERVED', { lang: langValue }),
      ]);

    const payload: EmailChangedNoticeTemplatePayload = {
      title: String(title),
      userName,
      subtitle: String(subtitle),
      paragraph: String(paragraph),
      dir: getLanguageDirection(langValue),
      appName: this.appName,
      rightsReservedText: String(rightsReservedText),
      lang: langValue,
    };
    return {
      htmlContent: emailChangedNoticeTemplate(payload),
      subject: String(subject),
    };
  }

  public async prepareTwoFactorNoticePayload(
    userName: string,
    variant: TwoFactorNoticeVariant,
    remainingCodesCount?: number,
    lang?: SupportedLanguage,
  ) {
    const langValue = (lang ||
      I18nContext.current()?.lang ||
      DEFAULT_LANGUAGE) as SupportedLanguage;
    const sectionMap = {
      enabled: 'ENABLED',
      disabled: 'DISABLED',
      recovery_used: 'RECOVERY_USED',
      legacy_reset: 'LEGACY_RESET',
    } as const satisfies Record<TwoFactorNoticeVariant, string>;
    const section = sectionMap[variant];
    const keys = {
      title: `mail.TWO_FACTOR_NOTICE.${section}.TITLE`,
      subtitle: `mail.TWO_FACTOR_NOTICE.${section}.SUBTITLE`,
      paragraph: `mail.TWO_FACTOR_NOTICE.${section}.PARAGRAPH`,
      subject: `mail.TWO_FACTOR_NOTICE.${section}.SUBJECT`,
    } satisfies Record<string, I18nPath>;

    const shouldWarnLowCodes =
      variant === 'recovery_used' &&
      remainingCodesCount !== undefined &&
      remainingCodesCount <= 2;

    const [
      title,
      subtitle,
      paragraph,
      subject,
      rightsReservedText,
      warningText,
    ] = await Promise.all([
      this.i18n.t(keys.title, { lang: langValue }),
      this.i18n.t(keys.subtitle, {
        lang: langValue,
        args: { appName: this.appName },
      }),
      this.i18n.t(keys.paragraph, {
        lang: langValue,
        args: { remainingCodesCount: remainingCodesCount ?? 0 },
      }),
      this.i18n.t(keys.subject, { lang: langValue }),
      this.i18n.t('mail.RIGHTS_RESERVED', { lang: langValue }),
      shouldWarnLowCodes
        ? this.i18n.t('mail.TWO_FACTOR_NOTICE.RECOVERY_LOW_WARNING', {
            lang: langValue,
            args: { remainingCodesCount },
          })
        : Promise.resolve(undefined),
    ]);

    const payload: TwoFactorNoticeTemplatePayload = {
      title: String(title),
      userName,
      subtitle: String(subtitle),
      paragraph: String(paragraph),
      ...(warningText !== undefined ? { warningText: String(warningText) } : {}),
      dir: getLanguageDirection(langValue),
      appName: this.appName,
      rightsReservedText: String(rightsReservedText),
      lang: langValue,
    };

    return {
      htmlContent: twoFactorNoticeTemplate(payload),
      subject: String(subject),
    };
  }

  public async prepareOAuthNoticePayload(
    userName: string,
    provider: string,
    variant: OAuthNoticeVariant,
    lang?: SupportedLanguage,
  ) {
    const langValue = (lang ||
      I18nContext.current()?.lang ||
      DEFAULT_LANGUAGE) as SupportedLanguage;
    const section = variant === 'linked' ? 'LINKED' : 'UNLINKED';
    const keys = {
      title: `mail.OAUTH_NOTICE.${section}.TITLE`,
      subtitle: `mail.OAUTH_NOTICE.${section}.SUBTITLE`,
      paragraph: `mail.OAUTH_NOTICE.${section}.PARAGRAPH`,
      subject: `mail.OAUTH_NOTICE.${section}.SUBJECT`,
    } satisfies Record<string, I18nPath>;

    const [title, subtitle, paragraph, subject, rightsReservedText] =
      await Promise.all([
        this.i18n.t(keys.title, { lang: langValue }),
        this.i18n.t(keys.subtitle, {
          lang: langValue,
          args: { appName: this.appName, provider },
        }),
        this.i18n.t(keys.paragraph, { lang: langValue }),
        this.i18n.t(keys.subject, { lang: langValue }),
        this.i18n.t('mail.RIGHTS_RESERVED', { lang: langValue }),
      ]);

    const payload: OAuthNoticeTemplatePayload = {
      title: String(title),
      userName,
      subtitle: String(subtitle),
      paragraph: String(paragraph),
      dir: getLanguageDirection(langValue),
      appName: this.appName,
      rightsReservedText: String(rightsReservedText),
      lang: langValue,
    };

    return {
      htmlContent: oauthNoticeTemplate(payload),
      subject: String(subject),
    };
  }

  private async buildPayload(
    keys: {
      title: I18nPath;
      subtitle: I18nPath;
      paragraph: I18nPath;
      subject: I18nPath;
    },
    langValue: SupportedLanguage,
    userName: string,
    otpCode = '',
  ) {
    const dir = getLanguageDirection(langValue);
    const title = await this.i18n.t(keys.title, { lang: langValue });
    const subtitle = await this.i18n.t(keys.subtitle, {
      lang: langValue,
      args: { appName: this.appName },
    });
    const paragraph = await this.i18n.t(keys.paragraph, { lang: langValue });
    const subject = await this.i18n.t(keys.subject, { lang: langValue });
    const rightsReservedText = await this.i18n.t('mail.RIGHTS_RESERVED', {
      lang: langValue,
    });

    const payload: OtpTemplatePayload = {
      title: String(title),
      userName,
      subtitle: String(subtitle),
      otpCode,
      paragraph: String(paragraph),
      dir,
      appName: this.appName,
      rightsReservedText: String(rightsReservedText),
      lang: langValue,
    };
    return { htmlContent: otpEmailTemplate(payload), subject: String(subject) };
  }
}
