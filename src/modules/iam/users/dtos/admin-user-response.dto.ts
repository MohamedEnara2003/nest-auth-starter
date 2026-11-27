import { ApiProperty } from '@nestjs/swagger';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { parseUserAgent } from '@common/helpers/agent-info.helper.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { maskIpAddress } from '@common/utils/ip.util.js';
import type { UserOAuthAccountEntity } from '@modules/iam/oauth/entities/user-oauth-account.entity.js';
import { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import { SessionDeviceInfoResponseDto } from '@modules/iam/sessions/dtos/session-response.dto.js';
import type { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import type { UserEntity } from '../entities/user.entity.js';
import { UserStatus } from '../enums/user-status.enum.js';
import { LinkedOAuthAccountDto } from './user-response.dto.js';

export class AdminUserSessionDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id!: string;

  @ApiProperty({ type: String, nullable: true, example: '203.0.113.0' })
  ipAddress!: string | null;

  @ApiProperty({ type: () => SessionDeviceInfoResponseDto })
  deviceInfo!: SessionDeviceInfoResponseDto;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastUsedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  revokedAt!: Date | null;

  @ApiProperty({
    enum: SessionRevokeReason,
    enumName: 'SessionRevokeReason',
    nullable: true,
  })
  revokeReason!: SessionRevokeReason | null;

  static fromEntity(session: UserSessionEntity): AdminUserSessionDto {
    const dto = new AdminUserSessionDto();
    dto.id = session.id;
    dto.ipAddress = maskIpAddress(session.ipAddress);
    dto.deviceInfo = parseUserAgent(session.userAgent);
    dto.createdAt = session.createdAt;
    dto.lastUsedAt = session.lastUsedAt;
    dto.expiresAt = session.expiresAt;
    dto.revokedAt = session.revokedAt;
    dto.revokeReason = session.revokeReason;
    return dto;
  }
}

export class AdminUserOAuthAccountDto extends LinkedOAuthAccountDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id!: string;

  @ApiProperty({
    description: 'External provider subject identifier.',
    type: String,
  })
  providerSubject!: string;

  static fromEntity(
    account: UserOAuthAccountEntity,
  ): AdminUserOAuthAccountDto {
    const dto = new AdminUserOAuthAccountDto();
    dto.id = account.id;
    dto.provider = account.provider as OAuthProvider;
    dto.providerSubject = account.providerSubject;
    dto.providerEmail = account.providerEmail;
    dto.linkedAt = account.createdAt;
    dto.lastLoginAt = account.lastLoginAt;
    return dto;
  }
}

export class AdminUserResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id!: string;

  @ApiProperty({ type: String, format: 'email' })
  email!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  emailVerifiedAt!: Date | null;

  @ApiProperty({ type: String, nullable: true })
  displayName!: string | null;

  @ApiProperty({ enum: SupportedLanguage, enumName: 'SupportedLanguage' })
  locale!: SupportedLanguage;

  @ApiProperty({ enum: SystemRoleEnum, enumName: 'SystemRoleEnum' })
  role!: SystemRoleEnum;

  @ApiProperty({ enum: UserStatus, enumName: 'UserStatus' })
  status!: UserStatus;

  @ApiProperty({ type: Boolean })
  twoFactorEnabled!: boolean;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastLoginAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  deletedAt!: Date | null;

  static fromEntity(user: UserEntity): AdminUserResponseDto {
    const dto = new AdminUserResponseDto();
    dto.id = user.id;
    dto.email = user.email;
    dto.emailVerifiedAt = user.emailVerifiedAt;
    dto.displayName = user.displayName;
    dto.locale = user.locale;
    dto.role = user.role;
    dto.status = user.status;
    dto.twoFactorEnabled = user.twoFactorEnabled;
    dto.lastLoginAt = user.lastLoginAt;
    dto.createdAt = user.createdAt;
    dto.updatedAt = user.updatedAt;
    dto.deletedAt = user.deletedAt;
    return dto;
  }
}

export class AdminUserDetailResponseDto extends AdminUserResponseDto {
  @ApiProperty({ type: () => [AdminUserSessionDto] })
  sessions!: AdminUserSessionDto[];

  @ApiProperty({ type: () => [AdminUserOAuthAccountDto] })
  oauthAccounts!: AdminUserOAuthAccountDto[];

  static override fromEntity(user: UserEntity): AdminUserDetailResponseDto {
    const dto = new AdminUserDetailResponseDto();
    Object.assign(dto, AdminUserResponseDto.fromEntity(user));
    dto.sessions = (user.sessions ?? []).map((s) =>
      AdminUserSessionDto.fromEntity(s),
    );
    dto.oauthAccounts = (user.oauthAccounts ?? []).map((a) =>
      AdminUserOAuthAccountDto.fromEntity(a),
    );
    return dto;
  }
}
