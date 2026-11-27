import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';
import { LimitQueryDto } from './limit-query.dto.js';

export class OffsetPaginationQueryDto extends LimitQueryDto {
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    default: 1,
    example: 1,
  })
  @IsInt({ message: 'validation.page.invalid' })
  @Min(1, { message: 'validation.page.invalid' })
  page: number = 1;
}
