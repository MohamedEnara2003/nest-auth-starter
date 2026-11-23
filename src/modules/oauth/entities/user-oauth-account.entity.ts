import { Check, Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { AbstractEntity } from '@infrastructure/database/data-access/abstract.entity.js';
import { enumCheck } from '@infrastructure/database/data-access/enum-check.js';
import { UserEntity } from '@modules/users/entities/user.entity.js';
import { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';

@Entity({ name: 'user_oauth_accounts' })
@Unique('user_oauth_accounts_provider_subject_uq', [
  'provider',
  'providerSubject',
])
@Unique('user_oauth_accounts_user_provider_uq', ['userId', 'provider'])
@Check(
  'user_oauth_accounts_provider_valid',
  enumCheck('provider', OAuthProvider),
)
@Check(
  'user_oauth_accounts_subject_length',
  'length("provider_subject") BETWEEN 1 AND 255',
)
@Check(
  'user_oauth_accounts_email_length',
  '"provider_email" IS NULL OR length("provider_email") <= 320',
)
@Check(
  'user_oauth_accounts_email_lowercase',
  '"provider_email" IS NULL OR "provider_email" = lower("provider_email")',
)
export class UserOAuthAccountEntity extends AbstractEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: UserEntity;

  @Column({ type: 'text' })
  provider: OAuthProvider;

  @Column({ type: 'text', name: 'provider_subject' })
  providerSubject: string;

  @Column({ type: 'text', name: 'provider_email', nullable: true })
  providerEmail: string | null;

  @Column({ type: 'timestamptz', name: 'last_login_at', nullable: true })
  lastLoginAt: Date | null;
}
