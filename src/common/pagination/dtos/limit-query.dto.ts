import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
} from '../pagination.constants.js';

export class LimitQueryDto {
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: MAX_PAGE_LIMIT,
    default: DEFAULT_PAGE_LIMIT,
    example: 20,
  })
  @IsInt({ message: 'validation.limit.invalid' })
  @Min(1, { message: 'validation.limit.invalid' })
  @Max(MAX_PAGE_LIMIT, { message: 'validation.limit.invalid' })
  limit: number = DEFAULT_PAGE_LIMIT;
}
