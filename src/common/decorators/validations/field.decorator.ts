import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsString,
  IsStrongPassword,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  EMAIL_MAX_LENGTH,
  EMAIL_MIN_LENGTH,
} from '@common/constants/email.constants.js';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@common/constants/password.constants.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import type { I18nPath } from '@common/i18n/generated/i18n.generated.js';

const invalidMessage = (key: I18nPath) => ({ message: key });

const trimString = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

export const EmailField = () =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim().toLowerCase() : value,
    ),
    IsString(invalidMessage('validation.email.invalid')),
    IsNotEmpty(invalidMessage('validation.email.invalid')),
    MinLength(EMAIL_MIN_LENGTH, invalidMessage('validation.email.invalid')),
    MaxLength(EMAIL_MAX_LENGTH, invalidMessage('validation.email.invalid')),
    IsEmail({}, invalidMessage('validation.email.invalid')),
  );

export interface PasswordFieldOptions {
  strong?: boolean;
}

export const PasswordField = ({ strong = true }: PasswordFieldOptions = {}) =>
  applyDecorators(
    IsString(invalidMessage('validation.password.invalid')),
    IsNotEmpty(invalidMessage('validation.password.invalid')),
    MinLength(
      PASSWORD_MIN_LENGTH,
      invalidMessage('validation.password.invalid'),
    ),
    ...(strong
      ? [
          IsStrongPassword(
            undefined,
            invalidMessage('validation.password.invalid'),
          ),
        ]
      : []),
    MaxLength(
      PASSWORD_MAX_LENGTH,
      invalidMessage('validation.password.invalid'),
    ),
  );

export const UserNameField = () =>
  applyDecorators(
    trimString(),
    IsString(invalidMessage('validation.name.invalid')),
    IsNotEmpty(invalidMessage('validation.name.invalid')),
    MinLength(2, invalidMessage('validation.name.invalid')),
    MaxLength(100, invalidMessage('validation.name.invalid')),
    Matches(
      /^[\u0600-\u06FFa-zA-Z]{2,}\s+[\u0600-\u06FFa-zA-Z\s]{2,}$/,
      invalidMessage('validation.name.invalid'),
    ),
  );

export const ChallengeIdField = () =>
  applyDecorators(
    trimString(),
    IsString(invalidMessage('validation.challengeId.invalid')),
    IsNotEmpty(invalidMessage('validation.challengeId.invalid')),
    MaxLength(128, invalidMessage('validation.challengeId.invalid')),
  );

export const VerificationCodeField = () =>
  applyDecorators(
    trimString(),
    IsString(invalidMessage('validation.code.invalid')),
    IsNotEmpty(invalidMessage('validation.code.invalid')),
    Matches(/^\d{6}$/, invalidMessage('validation.code.invalid')),
  );

export const RecoveryCodeField = () =>
  applyDecorators(
    trimString(),
    IsString(invalidMessage('validation.recoveryCode.invalid')),
    IsNotEmpty(invalidMessage('validation.recoveryCode.invalid')),
    MaxLength(64, invalidMessage('validation.recoveryCode.invalid')),
  );

export const TokenField = () =>
  applyDecorators(
    trimString(),
    IsString(invalidMessage('validation.token.invalid')),
    IsNotEmpty(invalidMessage('validation.token.invalid')),
    MaxLength(4096, invalidMessage('validation.token.invalid')),
  );

export const LocaleField = () =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim().toLowerCase() : value,
    ),
    IsEnum(SupportedLanguage, invalidMessage('validation.locale.invalid')),
  );

export const BooleanField = (message: I18nPath = 'validation.active.invalid') =>
  applyDecorators(
    Type(() => String),
    Transform(({ value }: { value: unknown }) => {
      if (value === 'true') return true;
      if (value === 'false') return false;
      return value;
    }),
    IsBoolean(invalidMessage(message)),
  );
