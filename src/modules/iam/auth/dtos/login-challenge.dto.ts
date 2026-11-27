import { ApiProperty } from '@nestjs/swagger';
import {
  ChallengeIdField,
  RecoveryCodeField,
  VerificationCodeField,
} from '@common/decorators/validations/field.decorator.js';

export class VerifyLoginDto {
  @ApiProperty({
    description:
      'Opaque pending login challenge identifier returned by `POST /api/v1/auth/login` or `POST /api/v1/auth/oauth/exchange` when `requiresVerification: true`. Must be redeemed from the same `User-Agent`.',
    type: String,
    minLength: 1,
    maxLength: 128,
    example: 'c_8f3e9b1d4a7c2e5f6a0b9c8d7e6f5a4b',
  })
  @ChallengeIdField()
  challengeId!: string;

  @ApiProperty({
    description: '6-digit numeric TOTP verification code from the authenticator app.',
    type: String,
    minLength: 6,
    maxLength: 6,
    pattern: '^\\d{6}$',
    example: '123456',
  })
  @VerificationCodeField()
  code!: string;
}

export class VerifyLoginRecoveryDto {
  @ApiProperty({
    description:
      'Opaque pending login challenge identifier returned by `POST /api/v1/auth/login` or `POST /api/v1/auth/oauth/exchange` when `requiresVerification: true`. Must be redeemed from the same `User-Agent`.',
    type: String,
    minLength: 1,
    maxLength: 128,
    example: 'c_8f3e9b1d4a7c2e5f6a0b9c8d7e6f5a4b',
  })
  @ChallengeIdField()
  challengeId!: string;

  @ApiProperty({
    description:
      'Single-use 16-character Crockford Base32 recovery code (hyphens and spaces are normalized automatically).',
    type: String,
    minLength: 1,
    maxLength: 64,
    example: 'ABCD-EFGH-JKMN-PQRS',
  })
  @RecoveryCodeField()
  recoveryCode!: string;
}
