import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { UserStatus } from '../enums/user-status.enum.js';
import {
  ADMIN_ASSIGNABLE_ROLES,
  type AdminAssignableRole,
} from './admin-create-user.dto.js';

export const ADMIN_UPDATABLE_STATUSES = [
  UserStatus.ACTIVE,
  UserStatus.SUSPENDED,
] as const;

export type AdminUpdatableStatus = (typeof ADMIN_UPDATABLE_STATUSES)[number];

export class AdminUpdateUserDto {
  @ApiPropertyOptional({
    description: 'Updated account status (`active` or `suspended`).',
    enum: ADMIN_UPDATABLE_STATUSES,
    example: UserStatus.SUSPENDED,
  })
  @IsOptional()
  @IsIn(ADMIN_UPDATABLE_STATUSES, { message: 'validation.invalid' })
  status?: AdminUpdatableStatus;

  @ApiPropertyOptional({
    description: 'Updated role (`user` or `admin` only; `super_admin` is forbidden).',
    enum: ADMIN_ASSIGNABLE_ROLES,
    example: SystemRoleEnumExample(),
  })
  @IsOptional()
  @IsIn(ADMIN_ASSIGNABLE_ROLES, { message: 'validation.invalid' })
  role?: AdminAssignableRole;
}

function SystemRoleEnumExample(): string {
  return 'admin';
}
