import { validate } from 'class-validator';
import { BooleanField, EmailField, PasswordField } from './field.decorator.js';
import { CustomValidationPipe } from '@common/pipes/custom-validation.pipe.js';

class EmailDto {
  @EmailField()
  email!: string;
}

class PasswordDto {
  @PasswordField()
  password!: string;
}

class BooleanDto {
  @BooleanField('validation.except_current.invalid')
  except_current!: boolean;
}

describe('DTO field validation decorators', () => {
  it('uses the email translation key for all email validation errors', async () => {
    const errors = await validate(
      Object.assign(new EmailDto(), { email: 'bad' }),
    );

    expect(Object.values(errors[0]?.constraints ?? {})).toContain(
      'validation.email.invalid',
    );
  });

  it('uses the decorator translation key as the validation issue message', async () => {
    const pipe = new CustomValidationPipe();

    await expect(
      pipe.transform({ email: 'bad' }, { type: 'body', metatype: EmailDto }),
    ).rejects.toMatchObject({
      issues: [
        {
          field: 'email',
          message: 'validation.email.invalid',
        },
      ],
    });
  });

  it('uses the password translation key for password strength errors', async () => {
    const errors = await validate(
      Object.assign(new PasswordDto(), { password: 'weakpass' }),
    );

    expect(Object.values(errors[0]?.constraints ?? {})).toContain(
      'validation.password.invalid',
    );
  });

  it('parses false query strings as false when implicit conversion is enabled', async () => {
    const pipe = new CustomValidationPipe();
    const result = await pipe.transform(
      { except_current: 'false' },
      { type: 'query', metatype: BooleanDto },
    );

    expect(result).toMatchObject({ except_current: false });
  });
});
