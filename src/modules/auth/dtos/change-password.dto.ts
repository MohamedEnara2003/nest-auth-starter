import { PasswordField } from '@common/decorators/validations/field.decorator.js';
import { Match } from '@common/decorators/validations/match.decorator.js';
import {
  OptionalSecondFactorCodeField,
  OptionalSecondFactorRecoveryCodeField,
} from '@common/decorators/validations/second-factor.decorator.js';

export class ChangePasswordDto {
  @PasswordField({ strong: false })
  currentPassword: string;

  @PasswordField()
  newPassword: string;

  @Match('newPassword')
  confirmPassword: string;

  @OptionalSecondFactorCodeField()
  code?: string;

  @OptionalSecondFactorRecoveryCodeField()
  recoveryCode?: string;
}
