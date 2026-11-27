import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@common/constants/password.constants.js';
import { PasswordField } from '@common/decorators/validations/field.decorator.js';
import {
  RequiredSecondFactorCodeField,
  RequiredSecondFactorRecoveryCodeField,
} from '@common/decorators/validations/second-factor.decorator.js';

export class DisableTwoFactorDto {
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
      '6-digit TOTP code from the authenticator app. **Exactly one** of `code` or `recoveryCode` must be provided (`code` XOR `recoveryCode`).',
    type: String,
    minLength: 6,
    maxLength: 6,
    pattern: '^\\d{6}$',
    example: '123456',
  })
  @RequiredSecondFactorCodeField()
  code?: string;

  @ApiPropertyOptional({
    description:
      'Single-use recovery code. **Exactly one** of `code` or `recoveryCode` must be provided (`code` XOR `recoveryCode`).',
    type: String,
    minLength: 1,
    maxLength: 64,
    example: 'ABCD-EFGH-JKMN-PQRS',
  })
  @RequiredSecondFactorRecoveryCodeField()
  recoveryCode?: string;
}
