import {
  ChallengeIdField,
  RecoveryCodeField,
  VerificationCodeField,
} from '@common/decorators/validations/field.decorator.js';

export class VerifyLoginDto {
  @ChallengeIdField()
  challengeId!: string;

  @VerificationCodeField()
  code!: string;
}

export class VerifyLoginRecoveryDto {
  @ChallengeIdField()
  challengeId!: string;

  @RecoveryCodeField()
  recoveryCode!: string;
}
