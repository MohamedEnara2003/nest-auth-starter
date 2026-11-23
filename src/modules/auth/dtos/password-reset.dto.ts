import {
  EmailField,
  PasswordField,
  TokenField,
} from '@common/decorators/validations/field.decorator.js';
import { Match } from '@common/decorators/validations/match.decorator.js';

export class RequestPasswordResetDto {
  @EmailField()
  email!: string;
}

export class ValidatePasswordResetDto {
  @TokenField()
  token!: string;
}

export class ConfirmPasswordResetDto {
  @TokenField()
  token!: string;

  @PasswordField()
  newPassword!: string;

  @Match('newPassword')
  confirmPassword: string;
}
