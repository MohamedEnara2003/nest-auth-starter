import { PasswordField } from '@common/decorators/validations/field.decorator.js';
import {
  RequiredSecondFactorCodeField,
  RequiredSecondFactorRecoveryCodeField,
} from '@common/decorators/validations/second-factor.decorator.js';

export class DisableTwoFactorDto {
  @PasswordField({ strong: false })
  password!: string;

  @RequiredSecondFactorCodeField()
  code?: string;

  @RequiredSecondFactorRecoveryCodeField()
  recoveryCode?: string;
}
