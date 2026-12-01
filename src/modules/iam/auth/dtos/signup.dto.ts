import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import {
  EMAIL_MAX_LENGTH,
  EMAIL_MIN_LENGTH,
} from '@common/constants/email.constants.js';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@common/constants/password.constants.js';
import {
  EmailField,
  LocaleField,
  PasswordField,
  UserNameField,
  VerificationCodeField,
} from '@common/decorators/validations/field.decorator.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { CaptchaRequestDto } from './captcha-request.dto.js';

export class SignupStartDto extends CaptchaRequestDto {
  @ApiProperty({
    description:
      'Candidate signup email address (trimmed and lowercased). Sends a 6-digit OTP if unregistered or an account-exists notice if already registered.',
    type: String,
    format: 'email',
    minLength: EMAIL_MIN_LENGTH,
    maxLength: EMAIL_MAX_LENGTH,
    example: 'jane.doe@example.com',
  })
  @EmailField()
  email!: string;
}

export class VerifySignupDto {
  @ApiProperty({
    description: 'Email address used when initiating signup.',
    type: String,
    format: 'email',
    minLength: EMAIL_MIN_LENGTH,
    maxLength: EMAIL_MAX_LENGTH,
    example: 'jane.doe@example.com',
  })
  @EmailField()
  email!: string;

  @ApiProperty({
    description: '6-digit numeric email verification OTP code.',
    type: String,
    minLength: 6,
    maxLength: 6,
    pattern: '^\\d{6}$',
    example: '123456',
  })
  @VerificationCodeField()
  code!: string;
}

export class ResendSignupDto {
  @ApiProperty({
    description: 'Email address to resend the signup verification OTP to (enumeration-safe).',
    type: String,
    format: 'email',
    minLength: EMAIL_MIN_LENGTH,
    maxLength: EMAIL_MAX_LENGTH,
    example: 'jane.doe@example.com',
  })
  @EmailField()
  email!: string;
}

export class CompleteSignupDto {
  @ApiProperty({
    description:
      'Strong account password (8–128 chars; must contain at least 1 uppercase letter, 1 lowercase letter, 1 number, and 1 symbol).',
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'Str0ng!Pass#2026',
  })
  @PasswordField()
  password!: string;

  @ApiPropertyOptional({
    description:
      'Optional full display name (2–100 chars; must contain at least two words of Latin or Arabic letters, minimum 2 letters per word).',
    type: String,
    minLength: 2,
    maxLength: 100,
    pattern: '^[\\u0600-\\u06FFa-zA-Z]{2,}\\s+[\\u0600-\\u06FFa-zA-Z\\s]{2,}$',
    example: 'Jane Doe',
  })
  @IsOptional()
  @UserNameField()
  displayName?: string;

  @ApiPropertyOptional({
    description: 'Preferred account language (`en` or `ar`). Defaults to `en` when omitted.',
    enum: SupportedLanguage,
    enumName: 'SupportedLanguage',
    default: SupportedLanguage.EN,
    example: SupportedLanguage.EN,
  })
  @IsOptional()
  @LocaleField()
  locale?: SupportedLanguage;
}
