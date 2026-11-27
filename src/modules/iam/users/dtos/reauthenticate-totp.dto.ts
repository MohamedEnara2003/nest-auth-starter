import { ApiProperty } from '@nestjs/swagger';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@common/constants/password.constants.js';
import {
  PasswordField,
  VerificationCodeField,
} from '@common/decorators/validations/field.decorator.js';

export class ReauthenticateWithTotpDto {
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

  @ApiProperty({
    description:
      '6-digit live TOTP code from the authenticator app (recovery codes cannot be used to regenerate recovery codes).',
    type: String,
    minLength: 6,
    maxLength: 6,
    pattern: '^\\d{6}$',
    example: '123456',
  })
  @VerificationCodeField()
  code!: string;
}
