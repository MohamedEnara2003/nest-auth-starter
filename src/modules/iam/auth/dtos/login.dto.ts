import { ApiProperty } from '@nestjs/swagger';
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
import { CaptchaRequestDto } from './captcha-request.dto.js';

export class LoginDto extends CaptchaRequestDto {
  @ApiProperty({
    description: 'Account email address (trimmed and normalized to lowercase).',
    type: String,
    format: 'email',
    minLength: EMAIL_MIN_LENGTH,
    maxLength: EMAIL_MAX_LENGTH,
    example: 'jane.doe@example.com',
  })
  @EmailField()
  email!: string;

  @ApiProperty({
    description: 'Account password.',
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'Str0ng!Pass#2026',
  })
  @PasswordField({ strong: false })
  password!: string;
}
