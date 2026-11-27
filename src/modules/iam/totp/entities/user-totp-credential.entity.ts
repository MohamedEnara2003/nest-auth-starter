import { Check, Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { AbstractEntity } from '@infrastructure/database/data-access/abstract.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';

@Entity({ name: 'user_totp_credentials' })
@Unique('user_totp_credentials_user_uq', ['userId'])
@Check(
  'user_totp_credentials_secret_len',
  'octet_length("encrypted_secret") BETWEEN 44 AND 256',
)
@Check('user_totp_credentials_key_ver_pos', '"key_version" >= 1')
@Check(
  'user_totp_credentials_step_nonneg',
  '"last_used_step" IS NULL OR "last_used_step" >= 0',
)
export class UserTotpCredentialEntity extends AbstractEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: UserEntity;

  @Column({ type: 'bytea', name: 'encrypted_secret' })
  encryptedSecret: Buffer;

  @Column({ type: 'smallint', name: 'key_version', default: 1 })
  keyVersion: number;

  @Column({ type: 'bigint', name: 'last_used_step', nullable: true })
  lastUsedStep: string | null;
}
