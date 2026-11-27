import { CustomValidationPipe } from '@common/pipes/custom-validation.pipe.js';
import { ChangePasswordDto } from '@modules/iam/auth/dtos/change-password.dto.js';
import { DeleteAccountDto } from '@modules/iam/users/dtos/delete-account.dto.js';
import { DisableTwoFactorDto } from '@modules/iam/users/dtos/disable-two-factor.dto.js';
import { RequestEmailChangeDto } from '@modules/iam/users/dtos/request-email-change.dto.js';

describe('Second-factor DTO validation decorators', () => {
  const pipe = new CustomValidationPipe();

  it('rejects DisableTwoFactorDto when both or neither factor is provided', async () => {
    await expect(
      pipe.transform(
        { password: 'Valid-Password-1!' },
        { type: 'body', metatype: DisableTwoFactorDto },
      ),
    ).rejects.toMatchObject({
      issues: [{ field: 'code', message: 'validation.codeXorRecovery.invalid' }],
    });

    await expect(
      pipe.transform(
        {
          password: 'Valid-Password-1!',
          code: '123456',
          recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
        },
        { type: 'body', metatype: DisableTwoFactorDto },
      ),
    ).rejects.toMatchObject({
      issues: [
        { field: 'code', message: 'validation.codeXorRecovery.invalid' },
        {
          field: 'recoveryCode',
          message: 'validation.codeXorRecovery.invalid',
        },
      ],
    });
  });

  it('allows omitted factor on optional step-up DTOs and rejects providing both factors', async () => {
    await expect(
      pipe.transform(
        { password: 'Valid-Password-1!' },
        { type: 'body', metatype: DeleteAccountDto },
      ),
    ).resolves.toMatchObject({ password: 'Valid-Password-1!' });

    for (const [metatype, payload] of [
      [
        DeleteAccountDto,
        {
          password: 'Valid-Password-1!',
          code: '123456',
          recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
        },
      ],
      [
        RequestEmailChangeDto,
        {
          email: 'next@example.test',
          password: 'Valid-Password-1!',
          code: '123456',
          recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
        },
      ],
      [
        ChangePasswordDto,
        {
          currentPassword: 'Valid-Password-1!',
          newPassword: 'New-Password-2!',
          confirmPassword: 'New-Password-2!',
          code: '123456',
          recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
        },
      ],
    ] as const) {
      await expect(
        pipe.transform(payload, { type: 'body', metatype }),
      ).rejects.toMatchObject({
        issues: [
          { field: 'code', message: 'validation.codeXorRecovery.invalid' },
          {
            field: 'recoveryCode',
            message: 'validation.codeXorRecovery.invalid',
          },
        ],
      });
    }
  });
});
