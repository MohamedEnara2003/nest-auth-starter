import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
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
  PasswordField,
} from '@common/decorators/validations/field.decorator.js';
import {
  OptionalSecondFactorCodeField,
  OptionalSecondFactorRecoveryCodeField,
} from '@common/decorators/validations/second-factor.decorator.js';

export class RequestEmailChangeDto {
  @ApiProperty({
    description:
      'New target email address (trimmed and normalized to lowercase). Must differ from the caller’s current email.',
    type: String,
    format: 'email',
    minLength: EMAIL_MIN_LENGTH,
    maxLength: EMAIL_MAX_LENGTH,
    example: 'new.email@example.com',
  })
  @EmailField()
  email!: string;

  @ApiProperty({
    description: 'Current account password for step-up reauthentication.',
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'Str0ng!Pass#2026',
  })
  @PasswordField({ strong: false })
  password!: string;

  @ApiPropertyOptional({
    description:
      '6-digit TOTP code. Required (mutually exclusive with `recoveryCode`) when `twoFactorEnabled` is `true` on the account.',
    type: String,
    minLength: 6,
    maxLength: 6,
    pattern: '^\\d{6}$',
    example: '123456',
  })
  @OptionalSecondFactorCodeField()
  code?: string;

  @ApiPropertyOptional({
    description:
      'Single-use recovery code. Accepted instead of `code` when `twoFactorEnabled` is `true`; mutually exclusive with `code`.',
    type: String,
    minLength: 1,
    maxLength: 64,
    example: 'ABCD-EFGH-JKMN-PQRS',
  })
  @OptionalSecondFactorRecoveryCodeField()
  recoveryCode?: string;
}
