import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@common/constants/password.constants.js';
import { PasswordField } from '@common/decorators/validations/field.decorator.js';
import { Match } from '@common/decorators/validations/match.decorator.js';
import {
  OptionalSecondFactorCodeField,
  OptionalSecondFactorRecoveryCodeField,
} from '@common/decorators/validations/second-factor.decorator.js';

export class ChangePasswordDto {
  @ApiProperty({
    description: 'Current account password for step-up reauthentication.',
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'OldStr0ng!Pass#2025',
  })
  @PasswordField({ strong: false })
  currentPassword: string;

  @ApiProperty({
    description:
      'New strong password (8–128 chars; requires uppercase, lowercase, number, and symbol).',
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'NewStr0ng!Pass#2026',
  })
  @PasswordField()
  newPassword: string;

  @ApiProperty({
    description: 'Confirmation string that must exactly match `newPassword`.',
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'NewStr0ng!Pass#2026',
  })
  @Match('newPassword')
  confirmPassword: string;

  @ApiPropertyOptional({
    description:
      '6-digit TOTP code. Required (mutually exclusive with `recoveryCode`) when `twoFactorEnabled` is `true` on the account; must not be sent alongside `recoveryCode`.',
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
      'Single-use 16-character Crockford Base32 recovery code. Accepted instead of `code` when `twoFactorEnabled` is `true`; mutually exclusive with `code`.',
    type: String,
    minLength: 1,
    maxLength: 64,
    example: 'ABCD-EFGH-JKMN-PQRS',
  })
  @OptionalSecondFactorRecoveryCodeField()
  recoveryCode?: string;
}
