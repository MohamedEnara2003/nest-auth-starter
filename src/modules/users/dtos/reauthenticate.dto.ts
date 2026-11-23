import { PasswordField } from '@common/decorators/validations/field.decorator.js';

export class ReauthenticateDto {
  @PasswordField({ strong: false })
  password!: string;
}
