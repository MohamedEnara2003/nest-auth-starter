import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  Unique,
} from 'typeorm';
import { AbstractCreatedEntity } from '@infrastructure/database/data-access/abstract.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';

@Entity({ name: 'user_recovery_codes' })
@Unique('user_recovery_codes_user_code_uq', ['userId', 'codeHash'])
@Index('user_recovery_codes_user_unused_idx', ['userId'], {
  where: '"used_at" IS NULL',
})
@Check('user_recovery_codes_hash_len', 'octet_length("code_hash") = 32')
@Check('user_recovery_codes_pepper_pos', '"pepper_version" >= 1')
export class UserRecoveryCodeEntity extends AbstractCreatedEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: UserEntity;

  @Column({ type: 'bytea', name: 'code_hash' })
  codeHash: Buffer;

  @Column({ type: 'smallint', name: 'pepper_version', default: 1 })
  pepperVersion: number;

  @Column({ type: 'timestamptz', name: 'used_at', nullable: true })
  usedAt: Date | null;
}
