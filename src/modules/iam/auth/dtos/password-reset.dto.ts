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
  TokenField,
} from '@common/decorators/validations/field.decorator.js';
import { Match } from '@common/decorators/validations/match.decorator.js';
import { CaptchaRequestDto } from './captcha-request.dto.js';

export class RequestPasswordResetDto extends CaptchaRequestDto {
  @ApiProperty({
    description:
      'Account email address (trimmed and lowercased). Enumeration-safe: always returns `202 Accepted` regardless of whether an active verified account exists.',
    type: String,
    format: 'email',
    minLength: EMAIL_MIN_LENGTH,
    maxLength: EMAIL_MAX_LENGTH,
    example: 'jane.doe@example.com',
  })
  @EmailField()
  email!: string;
}

export class ValidatePasswordResetDto {
  @ApiProperty({
    description:
      'Composite password reset token (`<uuidv4Locator>.<43CharBase64urlSecret>`) extracted from the reset link query parameter.',
    type: String,
    minLength: 1,
    maxLength: 4096,
    example:
      '550e8400-e29b-41d4-a716-446655440000.dGVzdC1yZXNldC10b2tlbi1zZWNyZXQtNDMtY2hhcnM',
  })
  @TokenField()
  token!: string;
}

export class ConfirmPasswordResetDto {
  @ApiProperty({
    description:
      'Single-use composite password reset token (`<uuidv4Locator>.<43CharBase64urlSecret>`).',
    type: String,
    minLength: 1,
    maxLength: 4096,
    example:
      '550e8400-e29b-41d4-a716-446655440000.dGVzdC1yZXNldC10b2tlbi1zZWNyZXQtNDMtY2hhcnM',
  })
  @TokenField()
  token!: string;

  @ApiProperty({
    description:
      'New strong password (8–128 chars; requires uppercase, lowercase, number, and symbol). Also initializes password login for OAuth-only accounts.',
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'NewStr0ng!Pass#2026',
  })
  @PasswordField()
  newPassword!: string;

  @ApiProperty({
    description: 'Must exactly match `newPassword`.',
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    example: 'NewStr0ng!Pass#2026',
  })
  @Match('newPassword')
  confirmPassword: string;
}
