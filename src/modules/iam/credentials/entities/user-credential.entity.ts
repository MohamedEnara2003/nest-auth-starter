import { Check, Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { AbstractEntity } from '@infrastructure/database/data-access/abstract.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';

@Entity({ name: 'user_credentials' })
@Unique('user_credentials_user_uq', ['userId'])
@Check(
  'user_credentials_hash_length',
  'length("password_hash") BETWEEN 32 AND 255',
)
@Check('user_credentials_pepper_pos', '"pepper_version" >= 1')
export class UserCredentialEntity extends AbstractEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: UserEntity;

  @Column({ type: 'text', name: 'password_hash' })
  passwordHash: string;

  @Column({ type: 'smallint', name: 'pepper_version', default: 1 })
  pepperVersion: number;

  @Column({
    type: 'timestamptz',
    name: 'password_changed_at',
    default: () => 'now()',
  })
  passwordChangedAt: Date;
}
