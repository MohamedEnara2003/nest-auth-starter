import { Check, Column, Entity, Index, OneToMany, type Relation } from 'typeorm';
import { AbstractEntity } from '@infrastructure/database/data-access/abstract.entity.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { UserStatus } from '../enums/user-status.enum.js';
import {
  DEFAULT_LANGUAGE,
  SupportedLanguage,
} from '@common/types/i18n.type.js';
import { SignupGeoSource } from '../enums/signup-geo-source.enum.js';
import { enumCheck } from '@infrastructure/database/data-access/enum-check.js';
import type { UserOAuthAccountEntity } from '@modules/iam/oauth/entities/user-oauth-account.entity.js';
import type { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';

@Entity({ name: 'users' })
@Index('users_email_uq', ['email'], { unique: true })
@Index('users_phone_uq', ['phone'], {
  unique: true,
  where: '"phone" IS NOT NULL',
})
@Index('users_elevated_role_idx', ['role'], { where: `"role" <> 'user'` })
@Index('users_created_at_id_idx', ['createdAt', 'id'])
@Check('users_email_length', 'length("email") <= 320')
@Check('users_email_lowercase', '"email" = lower("email")')
@Check(
  'users_email_format',
  `"email" ~* '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'`,
)
@Check(
  'users_display_name_length',
  '"display_name" IS NULL OR length("display_name") <= 100',
)
@Check('users_phone_length', '"phone" IS NULL OR length("phone") <= 20')
@Check(
  'users_avatar_url_length',
  '"avatar_url" IS NULL OR length("avatar_url") <= 2048',
)
@Check('users_role_valid', enumCheck('role', SystemRoleEnum))
@Check('users_status_valid', enumCheck('status', UserStatus))
@Check('users_locale_valid', enumCheck('locale', SupportedLanguage))
@Check(
  'users_deleted_consistent',
  `("status" = 'deleted') = ("deleted_at" IS NOT NULL)`,
)
@Check(
  'users_signup_country_format',
  `"signup_country" IS NULL OR "signup_country" ~ '^[A-Z]{2}$'`,
)
@Check(
  'users_region_length',
  '"signup_region" IS NULL OR length("signup_region") <= 100',
)
@Check(
  'users_city_length',
  '"signup_city" IS NULL OR length("signup_city") <= 100',
)
@Check(
  'users_timezone_length',
  '"signup_timezone" IS NULL OR length("signup_timezone") <= 64',
)
@Check(
  'users_geo_source_valid',
  enumCheck('signup_geo_source', SignupGeoSource),
)
export class UserEntity extends AbstractEntity {
  @Column({ type: 'text' })
  email: string;

  @Column({ type: 'timestamptz', name: 'email_verified_at', nullable: true })
  emailVerifiedAt: Date | null;

  @Column({ type: 'text', name: 'display_name', nullable: true })
  displayName: string | null;

  @Column({ type: 'text', nullable: true })
  phone: string | null;

  @Column({ type: 'text', name: 'avatar_url', nullable: true })
  avatarUrl: string | null;

  @Column({ type: 'text', default: SystemRoleEnum.USER })
  role: SystemRoleEnum;

  @Column({ type: 'boolean', name: 'two_factor_enabled', default: false })
  twoFactorEnabled: boolean;

  @Column({ type: 'text', default: UserStatus.ACTIVE })
  status: UserStatus;

  @Column({ type: 'text', default: DEFAULT_LANGUAGE })
  locale: SupportedLanguage;

  @Column({ type: 'timestamptz', name: 'last_login_at', nullable: true })
  lastLoginAt: Date | null;

  @Column({ type: 'inet', name: 'signup_ip', nullable: true })
  signupIp: string | null;

  @Column({ type: 'text', name: 'signup_country', nullable: true })
  signupCountry: string | null;

  @Column({ type: 'text', name: 'signup_region', nullable: true })
  signupRegion: string | null;

  @Column({ type: 'text', name: 'signup_city', nullable: true })
  signupCity: string | null;

  @Column({ type: 'text', name: 'signup_timezone', nullable: true })
  signupTimezone: string | null;

  @Column({ type: 'text', name: 'signup_geo_source', nullable: true })
  signupGeoSource: SignupGeoSource | null;

  @Column({
    type: 'timestamptz',
    name: 'signup_geo_resolved_at',
    nullable: true,
  })
  signupGeoResolvedAt: Date | null;

  @Column({ type: 'timestamptz', name: 'deleted_at', nullable: true })
  deletedAt: Date | null;

  @OneToMany('UserSessionEntity', 'user')
  sessions?: Relation<UserSessionEntity[]>;

  @OneToMany('UserOAuthAccountEntity', 'user')
  oauthAccounts?: Relation<UserOAuthAccountEntity[]>;
}
