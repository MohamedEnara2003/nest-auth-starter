import {
  PasswordField,
  VerificationCodeField,
} from '@common/decorators/validations/field.decorator.js';

export class ReauthenticateWithTotpDto {
  @PasswordField({ strong: false })
  password!: string;

  @VerificationCodeField()
  code!: string;
}
