import { ApiProperty } from '@nestjs/swagger';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@common/constants/password.constants.js';
import { PasswordField } from '@common/decorators/validations/field.decorator.js';

export class ReauthenticateDto {
  @ApiProperty({
    description: 'Current account password required to initiate TOTP 2FA enrollment.',
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'Str0ng!Pass#2026',
  })
  @PasswordField({ strong: false })
  password!: string;
}
