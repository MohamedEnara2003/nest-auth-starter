import { applyDecorators } from '@nestjs/common';
import {
  Validate,
  ValidateIf,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';
import {
  RecoveryCodeField,
  VerificationCodeField,
} from './field.decorator.js';

interface SecondFactorFields {
  code?: unknown;
  recoveryCode?: unknown;
}

@ValidatorConstraint({ name: 'secondFactorXor', async: false })
class SecondFactorXorConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const obj = args.object as SecondFactorFields;
    return Boolean(obj.code) !== Boolean(obj.recoveryCode);
  }

  defaultMessage(): string {
    return 'validation.codeXorRecovery.invalid';
  }
}

@ValidatorConstraint({ name: 'secondFactorNotBoth', async: false })
class SecondFactorNotBothConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const obj = args.object as SecondFactorFields;
    return !(Boolean(obj.code) && Boolean(obj.recoveryCode));
  }

  defaultMessage(): string {
    return 'validation.codeXorRecovery.invalid';
  }
}

export const RequiredSecondFactorCodeField = () =>
  applyDecorators(
    ValidateIf(
      (dto: SecondFactorFields) =>
        dto.code !== undefined || dto.recoveryCode === undefined,
    ),
    Validate(SecondFactorXorConstraint),
    VerificationCodeField(),
  );

export const RequiredSecondFactorRecoveryCodeField = () =>
  applyDecorators(
    ValidateIf((dto: SecondFactorFields) => dto.recoveryCode !== undefined),
    Validate(SecondFactorXorConstraint),
    RecoveryCodeField(),
  );

export const OptionalSecondFactorCodeField = () =>
  applyDecorators(
    ValidateIf((dto: SecondFactorFields) => dto.code !== undefined),
    Validate(SecondFactorNotBothConstraint),
    VerificationCodeField(),
  );

export const OptionalSecondFactorRecoveryCodeField = () =>
  applyDecorators(
    ValidateIf((dto: SecondFactorFields) => dto.recoveryCode !== undefined),
    Validate(SecondFactorNotBothConstraint),
    RecoveryCodeField(),
  );
