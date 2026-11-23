import {
  EmailField,
  PasswordField,
} from '@common/decorators/validations/field.decorator.js';

export class LoginDto {
  @EmailField()
  email!: string;

  @PasswordField({ strong: false })
  password!: string;
}
