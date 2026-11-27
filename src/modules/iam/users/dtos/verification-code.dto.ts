import { ApiProperty } from '@nestjs/swagger';
import { VerificationCodeField } from '@common/decorators/validations/field.decorator.js';

export class VerificationCodeDto {
  @ApiProperty({
    description:
      '6-digit numeric verification code (email OTP when confirming an email change, or authenticator TOTP code when confirming 2FA enrollment).',
    type: String,
    minLength: 6,
    maxLength: 6,
    pattern: '^\\d{6}$',
    example: '123456',
  })
  @VerificationCodeField()
  code!: string;
}
