import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { AbstractEntity } from '@infrastructure/database/data-access/abstract.entity.js';
import { enumCheck } from '@infrastructure/database/data-access/enum-check.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { SessionRevokeReason } from '../enums/session-revoke-reason.enum.js';

@Entity({ name: 'user_sessions' })
@Index('user_sessions_refresh_token_hash_uq', ['refreshTokenHash'], {
  unique: true,
})
@Index('user_sessions_refresh_locator_uq', ['refreshTokenLocator'], {
  unique: true,
})
@Index('user_sessions_user_active_created_idx', ['userId', 'createdAt'], {
  where: '"revoked_at" IS NULL',
})
@Index('user_sessions_user_id_idx', ['userId'])
@Index('user_sessions_expires_at_idx', ['expiresAt'], {
  where: '"revoked_at" IS NULL',
})
@Index('user_sessions_revoked_by_idx', ['revokedBy'], {
  where: '"revoked_by" IS NOT NULL',
})
@Index('user_sessions_revoked_at_idx', ['revokedAt'], {
  where: '"revoked_at" IS NOT NULL',
})
@Index('user_sessions_absolute_expires_at_idx', ['absoluteExpiresAt'])
@Check(
  'user_sessions_token_hash_len',
  'octet_length("refresh_token_hash") = 32',
)
@Check(
  'user_sessions_prev_hash_len',
  '"previous_refresh_token_hash" IS NULL OR octet_length("previous_refresh_token_hash") = 32',
)
@Check('user_sessions_pepper_pos', '"pepper_version" >= 1')
@Check(
  'user_sessions_rotation_pair',
  '("previous_refresh_token_hash" IS NULL) = ("rotated_at" IS NULL)',
)
@Check(
  'user_sessions_reason_valid',
  enumCheck('revoke_reason', SessionRevokeReason),
)
@Check(
  'user_sessions_revoked_consistent',
  '("revoked_at" IS NULL) = ("revoke_reason" IS NULL)',
)
@Check(
  'user_sessions_revoked_by_valid',
  '"revoked_by" IS NULL OR "revoked_at" IS NOT NULL',
)
@Check(
  'user_sessions_expiry',
  '"expires_at" > "created_at" AND "expires_at" <= "absolute_expires_at"',
)
@Check(
  'user_sessions_user_agent_len',
  '"user_agent" IS NULL OR char_length("user_agent") <= 1024',
)
@Check(
  'user_sessions_device_length',
  '"device_id" IS NULL OR length("device_id") <= 128',
)
export class UserSessionEntity extends AbstractEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: UserEntity;

  @Column({ type: 'bytea', name: 'refresh_token_hash' })
  refreshTokenHash: Buffer;

  @Column({ type: 'text', name: 'refresh_token_locator' })
  refreshTokenLocator: string;

  @Column({
    type: 'bytea',
    name: 'previous_refresh_token_hash',
    nullable: true,
  })
  previousRefreshTokenHash: Buffer | null;

  @Column({ type: 'smallint', name: 'pepper_version', default: 1 })
  pepperVersion: number;

  @Column({
    type: 'smallint',
    name: 'previous_pepper_version',
    nullable: true,
  })
  previousPepperVersion: number | null;

  @Column({ type: 'timestamptz', name: 'rotated_at', nullable: true })
  rotatedAt: Date | null;

  @Column({ type: 'timestamptz', name: 'expires_at' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', name: 'absolute_expires_at' })
  absoluteExpiresAt: Date;

  @Column({ type: 'timestamptz', name: 'revoked_at', nullable: true })
  revokedAt: Date | null;

  @Column({ type: 'text', name: 'revoke_reason', nullable: true })
  revokeReason: SessionRevokeReason | null;

  @Column({ type: 'uuid', name: 'revoked_by', nullable: true })
  revokedBy: string | null;

  @Column({ type: 'inet', name: 'ip_address', nullable: true })
  ipAddress: string | null;

  @Column({ type: 'text', name: 'user_agent', nullable: true })
  userAgent: string | null;

  @Column({ type: 'text', name: 'device_id', nullable: true })
  deviceId: string | null;

  @Column({ type: 'timestamptz', name: 'last_used_at', nullable: true })
  lastUsedAt: Date | null;
}
