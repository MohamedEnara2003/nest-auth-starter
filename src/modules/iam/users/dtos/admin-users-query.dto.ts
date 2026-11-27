import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { OffsetPaginationQueryDto } from '@common/pagination/dtos/offset-pagination-query.dto.js';
import type { SortDirection } from '@common/pagination/pagination.types.js';
import { UserStatus } from '../enums/user-status.enum.js';

export class ListAdminUsersQueryDto extends OffsetPaginationQueryDto {
  @ApiPropertyOptional({
    type: String,
    example: 'createdAt',
    description: 'Sort field (`createdAt`, `email`, `status`, `role`, `lastLoginAt`).',
  })
  @IsOptional()
  @IsString({ message: 'validation.sortBy.invalid' })
  @MaxLength(64, { message: 'validation.sortBy.invalid' })
  sortBy?: string;

  @ApiPropertyOptional({ enum: ['ASC', 'DESC'] })
  @IsOptional()
  @IsIn(['ASC', 'DESC'], { message: 'validation.sortOrder.invalid' })
  sortOrder?: SortDirection;

  @ApiPropertyOptional({
    enum: UserStatus,
    enumName: 'UserStatus',
    description: 'Filter users by account status.',
  })
  @IsOptional()
  @IsEnum(UserStatus, { message: 'validation.invalid' })
  status?: UserStatus;

  @ApiPropertyOptional({
    enum: SystemRoleEnum,
    enumName: 'SystemRoleEnum',
    description: 'Filter users by system role.',
  })
  @IsOptional()
  @IsEnum(SystemRoleEnum, { message: 'validation.invalid' })
  role?: SystemRoleEnum;

  @ApiPropertyOptional({
    type: String,
    maxLength: 100,
    description: 'Case-insensitive substring search across email and displayName.',
  })
  @IsOptional()
  @IsString({ message: 'validation.invalid' })
  @MaxLength(100, { message: 'validation.invalid' })
  search?: string;
}
