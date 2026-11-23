import {
  EmailField,
  PasswordField,
} from '@common/decorators/validations/field.decorator.js';
import {
  OptionalSecondFactorCodeField,
  OptionalSecondFactorRecoveryCodeField,
} from '@common/decorators/validations/second-factor.decorator.js';

export class RequestEmailChangeDto {
  @EmailField()
  email!: string;

  @PasswordField({ strong: false })
  password!: string;

  @OptionalSecondFactorCodeField()
  code?: string;

  @OptionalSecondFactorRecoveryCodeField()
  recoveryCode?: string;
}
