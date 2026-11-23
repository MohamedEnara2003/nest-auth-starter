import { VerificationCodeField } from '@common/decorators/validations/field.decorator.js';

export class VerificationCodeDto {
  @VerificationCodeField()
  code!: string;
}
