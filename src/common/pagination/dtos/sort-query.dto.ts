import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { SortDirection } from '../pagination.types.js';

export class SortQueryDto {
  @ApiPropertyOptional({ type: String, example: 'createdAt' })
  @IsOptional()
  @IsString({ message: 'validation.sortBy.invalid' })
  @MaxLength(64, { message: 'validation.sortBy.invalid' })
  sortBy?: string;

  @ApiPropertyOptional({ enum: ['ASC', 'DESC'] })
  @IsOptional()
  @IsIn(['ASC', 'DESC'], { message: 'validation.sortOrder.invalid' })
  sortOrder?: SortDirection;
}
