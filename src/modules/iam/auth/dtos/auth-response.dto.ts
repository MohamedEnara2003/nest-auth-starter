import { ApiProperty } from '@nestjs/swagger';
import { JWT_ACCESS_TTL_SECONDS } from '@infrastructure/jwt/jwt.constants.js';

export class SessionTokenResponseDto {
  @ApiProperty({
    description:
      'Signed RS256 Bearer JWT access token containing `sub` (userId), `sid` (sessionId), `role`, and `jti` claims.',
    type: String,
    example: 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImxvY2FsLWtleS0xIiwidHlwIjoiSldUIn0.eyJzdWIiOiI1NTBlODQwMC1lMjliLTQxZDQtYTcxNi00NDY2NTU0NDAwMDAifQ.signature-placeholder',
  })
  accessToken!: string;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the issued access token expires.',
    type: String,
    format: 'date-time',
    example: '2026-11-24T14:10:00.000Z',
  })
  expiresAt!: Date;

  @ApiProperty({
    description: 'Access token lifetime in seconds (`600` seconds / 10 minutes).',
    type: Number,
    example: JWT_ACCESS_TTL_SECONDS,
  })
  expiresInSeconds!: number;
}

export class LoginChallengeResponseDto {
  @ApiProperty({
    description:
      'Discriminator flag indicating primary authentication succeeded and a second-factor TOTP or recovery code is required to complete sign-in.',
    type: Boolean,
    enum: [true],
    example: true,
  })
  requiresVerification!: true;

  @ApiProperty({
    description:
      'Single-use opaque challenge identifier bound to the caller `User-Agent`. Submit to `POST /api/v1/auth/login/verify` or `POST /api/v1/auth/login/recovery`.',
    type: String,
    maxLength: 128,
    example: 'c_8f3e9b1d4a7c2e5f6a0b9c8d7e6f5a4b',
  })
  challengeId!: string;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the pending login challenge expires.',
    type: String,
    format: 'date-time',
    example: '2026-11-24T14:05:00.000Z',
  })
  expiresAt!: Date;
}

export class OtpDispatchResponseDto {
  @ApiProperty({
    description:
      'Uniform dispatch status (`"sent"`). Returned identically for registered, unregistered, and rate-limited signup emails to prevent account enumeration.',
    type: String,
    enum: ['sent'],
    example: 'sent',
  })
  status!: 'sent';

  @ApiProperty({
    description:
      'Client cooldown hint in milliseconds (`0` on enumeration-safe signup endpoints).',
    type: Number,
    minimum: 0,
    example: 0,
  })
  cooldownMs!: number;
}

export class PasswordResetTokenValidResponseDto {
  @ApiProperty({
    description: 'Indicates the password reset token is well-formed, unused, and unexpired.',
    type: Boolean,
    enum: [true],
    example: true,
  })
  valid!: true;
}

export class PasswordChangedResponseDto {
  @ApiProperty({
    description:
      'Indicates the password was updated and non-exempt active sessions were revoked.',
    type: Boolean,
    enum: [true],
    example: true,
  })
  changed!: true;
}
