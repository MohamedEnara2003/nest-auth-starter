import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { AbstractCreatedEntity } from '@infrastructure/database/data-access/abstract.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';

@Entity({ name: 'password_reset_tokens' })
@Index('password_reset_tokens_token_hash_uq', ['tokenHash'], { unique: true })
@Index('password_reset_tokens_user_id_unused_uq', ['userId'], {
  unique: true,
  where: '"used_at" IS NULL',
})
@Index('password_reset_tokens_user_id_idx', ['userId'])
@Index('password_reset_tokens_expires_at_idx', ['expiresAt'], {
  where: '"used_at" IS NULL',
})
@Check('password_reset_tokens_hash_len', 'octet_length("token_hash") = 32')
@Check('password_reset_tokens_pepper_pos', '"pepper_version" >= 1')
@Check(
  'password_reset_tokens_redirect_len',
  '"redirect_path" IS NULL OR length("redirect_path") <= 255',
)
@Check(
  'password_reset_tokens_redirect_path_safe',
  `"redirect_path" IS NULL OR "redirect_path" ~ '^/([^/\\\\].*)?$'`,
)
@Check('password_reset_tokens_expiry', '"expires_at" > "created_at"')
export class PasswordResetTokenEntity extends AbstractCreatedEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: UserEntity;

  @Column({ type: 'bytea', name: 'token_hash' })
  tokenHash: Buffer;

  @Column({ type: 'smallint', name: 'pepper_version', default: 1 })
  pepperVersion: number;

  @Column({ type: 'timestamptz', name: 'expires_at' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', name: 'used_at', nullable: true })
  usedAt: Date | null;

  @Column({ type: 'inet', name: 'requested_ip', nullable: true })
  requestedIp: string | null;

  @Column({ type: 'text', name: 'redirect_path', nullable: true })
  redirectPath: string | null;
}
