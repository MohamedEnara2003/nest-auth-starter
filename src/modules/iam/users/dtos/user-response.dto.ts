import { ApiProperty } from '@nestjs/swagger';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import { UserStatus } from '../enums/user-status.enum.js';

export class UserProfileResponseDto {
  @ApiProperty({
    description: 'Unique user identifier (UUIDv4).',
    type: String,
    format: 'uuid',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  id!: string;

  @ApiProperty({
    description: 'Normalized lowercase primary email address.',
    type: String,
    format: 'email',
    example: 'jane.doe@example.com',
  })
  email!: string;

  @ApiProperty({
    description: 'User display name, or `null` / empty string when unset.',
    type: String,
    nullable: true,
    example: 'Jane Doe',
  })
  displayName!: string | null;

  @ApiProperty({
    description: 'Preferred UI and notification language (`en` or `ar`).',
    enum: SupportedLanguage,
    enumName: 'SupportedLanguage',
    example: SupportedLanguage.EN,
  })
  locale!: SupportedLanguage;

  @ApiProperty({
    description: 'Assigned system authorization role.',
    enum: SystemRoleEnum,
    enumName: 'SystemRoleEnum',
    example: SystemRoleEnum.USER,
  })
  role!: SystemRoleEnum;

  @ApiProperty({
    description: 'Current account lifecycle status.',
    enum: UserStatus,
    enumName: 'UserStatus',
    example: UserStatus.ACTIVE,
  })
  status!: UserStatus;

  @ApiProperty({
    description: 'Whether TOTP two-factor authentication is currently enabled.',
    type: Boolean,
    example: false,
  })
  twoFactorEnabled!: boolean;

  @ApiProperty({
    description:
      'Whether the user has a local password credential (`false` for OAuth-only accounts until password reset sets one).',
    type: Boolean,
    example: true,
  })
  hasPassword!: boolean;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the account was created.',
    type: String,
    format: 'date-time',
    example: '2026-11-24T12:00:00.000Z',
  })
  createdAt!: Date;
}

export class EmailChangedResponseDto {
  @ApiProperty({
    description: 'Newly confirmed primary email address (normalized lowercase).',
    type: String,
    format: 'email',
    example: 'new.email@example.com',
  })
  email!: string;
}

export class TotpSetupResponseDto {
  @ApiProperty({
    description:
      'Base32-encoded shared TOTP secret for manual entry into an authenticator app.',
    type: String,
    example: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  })
  secret!: string;

  @ApiProperty({
    description: 'Standard `otpauth://totp/...` URI compatible with authenticator apps.',
    type: String,
    format: 'uri',
    example:
      'otpauth://totp/App:jane.doe%40example.com?issuer=App&secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&algorithm=SHA1&digits=6&period=30',
  })
  otpauthUri!: string;

  @ApiProperty({
    description: 'PNG QR code encoded as a `data:image/png;base64,...` data URL.',
    type: String,
    example: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  })
  qrCodeDataUrl!: string;

  @ApiProperty({
    description:
      'ISO-8601 UTC timestamp when the pending TOTP enrollment secret expires in Redis (`TOTP_SETUP_TTL_SECONDS`, default 600s).',
    type: String,
    format: 'date-time',
    example: '2026-11-24T14:10:00.000Z',
  })
  expiresAt!: Date;
}

export class RecoveryCodesResponseDto {
  @ApiProperty({
    description:
      '10 single-use 80-bit Crockford Base32 recovery codes formatted as `XXXX-XXXX-XXXX-XXXX`. Shown only once at enrollment confirmation or regeneration.',
    type: [String],
    minItems: 10,
    maxItems: 10,
    example: [
      'ABCD-EFGH-JKMN-PQRS',
      'TVWX-YZ01-2345-6789',
      '9876-5432-10ZY-XWVT',
      'SRQP-NMKJ-HGFE-DCBA',
      '1A2B-3C4D-5E6F-7G8H',
      '9J0K-1M2N-3P4Q-5R6S',
      '7T8V-9W0X-1Y2Z-3A4B',
      '5C6D-7E8F-9G0H-1J2K',
      '3M4N-5P6Q-7R8S-9T0V',
      '1W2X-3Y4Z-5A6B-7C8D',
    ],
  })
  recoveryCodes!: string[];
}

export class RecoveryCodesStatusResponseDto {
  @ApiProperty({
    description: 'Number of unused recovery codes remaining for the user (`0`–`10`).',
    type: Number,
    minimum: 0,
    maximum: 10,
    example: 10,
  })
  remainingCount!: number;
}

export class LinkedOAuthAccountDto {
  @ApiProperty({
    description: 'Linked OAuth 2.0 / OIDC identity provider.',
    enum: OAuthProvider,
    enumName: 'OAuthProvider',
    example: OAuthProvider.GOOGLE,
  })
  provider!: OAuthProvider;

  @ApiProperty({
    description: 'Email address reported by the OAuth provider at link/login time, or `null`.',
    type: String,
    format: 'email',
    nullable: true,
    example: 'jane.doe@gmail.com',
  })
  providerEmail!: string | null;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the OAuth provider was linked.',
    type: String,
    format: 'date-time',
    example: '2026-11-24T12:00:00.000Z',
  })
  linkedAt!: Date;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp of the most recent OAuth sign-in via this provider, or `null` if never used to sign in.',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-11-24T13:30:00.000Z',
  })
  lastLoginAt!: Date | null;
}

export class LinkedOAuthAccountsResponseDto {
  @ApiProperty({
    description: 'OAuth accounts currently linked to the authenticated user.',
    type: () => [LinkedOAuthAccountDto],
  })
  accounts!: LinkedOAuthAccountDto[];
}

export class OAuthLinkStartResponseDto {
  @ApiProperty({
    description:
      'Provider OAuth 2.0 / OIDC authorization URL (with PKCE `code_challenge`, `state`, and `nonce`) to navigate the browser to.',
    type: String,
    format: 'uri',
    example:
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=example&redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fapi%2Fv1%2Fauth%2Foauth%2Fgoogle%2Fcallback&response_type=code&scope=openid+email+profile',
  })
  authorizationUrl!: string;

  @ApiProperty({
    description:
      'ISO-8601 UTC timestamp when the OAuth link transaction state and `oauth_tx` cookie expire.',
    type: String,
    format: 'date-time',
    example: '2026-11-24T14:05:00.000Z',
  })
  expiresAt!: Date;
}
