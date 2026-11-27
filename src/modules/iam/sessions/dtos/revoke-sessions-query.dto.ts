import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import { BooleanField } from '@common/decorators/validations/field.decorator.js';

export class RevokeSessionsQueryDto {
  @ApiPropertyOptional({
    description:
      'When `true`, revokes all active sessions **except** the caller’s current session and preserves the current refresh cookie. When `false` or omitted, revokes **all** sessions including the current session and clears the refresh cookie.',
    type: Boolean,
    default: false,
    example: true,
  })
  @IsOptional()
  @BooleanField('validation.except_current.invalid')
  except_current?: boolean;
}
