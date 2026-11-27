import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { MutuallyExclusive } from '@common/decorators/validations/mutually-exclusive.decorator.js';
import { MAX_CURSOR_LENGTH } from '../pagination.constants.js';
import { LimitQueryDto } from './limit-query.dto.js';

export class CursorPaginationQueryDto extends LimitQueryDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_CURSOR_LENGTH,
    description: 'Opaque cursor for forward pagination.',
  })
  @IsOptional()
  @IsString({ message: 'validation.after.invalid' })
  @MaxLength(MAX_CURSOR_LENGTH, { message: 'validation.after.invalid' })
  after?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_CURSOR_LENGTH,
    description: 'Opaque cursor for backward pagination.',
  })
  @IsOptional()
  @IsString({ message: 'validation.before.invalid' })
  @MaxLength(MAX_CURSOR_LENGTH, { message: 'validation.before.invalid' })
  @MutuallyExclusive('after', { message: 'validation.cursor.exclusive' })
  before?: string;
}
