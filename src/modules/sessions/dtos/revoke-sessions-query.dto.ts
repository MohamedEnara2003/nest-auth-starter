import { IsOptional } from 'class-validator';
import { BooleanField } from '@common/decorators/validations/field.decorator.js';

export class RevokeSessionsQueryDto {
  @IsOptional()
  @BooleanField('validation.except_current.invalid')
  except_current?: boolean;
}
