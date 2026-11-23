import { IsOptional } from 'class-validator';
import {
  EmailField,
  LocaleField,
  PasswordField,
  UserNameField,
  VerificationCodeField,
} from '@common/decorators/validations/field.decorator.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';

export class SignupStartDto {
  @EmailField()
  email!: string;
}

export class VerifySignupDto {
  @EmailField()
  email!: string;

  @VerificationCodeField()
  code!: string;
}

export class ResendSignupDto {
  @EmailField()
  email!: string;
}

export class CompleteSignupDto {
  @PasswordField()
  password!: string;

  @IsOptional()
  @UserNameField()
  displayName?: string;

  @IsOptional()
  @LocaleField()
  locale?: SupportedLanguage;
}
