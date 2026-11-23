import type { EntityManager } from 'typeorm';
import { AppException } from '@common/exceptions/app.exception.js';
import type { TotpService } from '../services/totp.service.js';

export interface SecondFactorStepUpInput {
  code?: string;
  recoveryCode?: string;
}

export function assertSecondFactorPresent(input: SecondFactorStepUpInput): void {
  if (Boolean(input.code) === Boolean(input.recoveryCode)) {
    throw AppException.validationFailed([
      { field: 'code', message: 'validation.codeXorRecovery.invalid' },
    ]);
  }
}

export async function verifySecondFactorStepUp(
  totpService: TotpService,
  userId: string,
  input: SecondFactorStepUpInput,
  entityManager: EntityManager,
): Promise<void> {
  assertSecondFactorPresent(input);

  if (input.code !== undefined) {
    await totpService.verifyUserTotp(userId, input.code, entityManager);
    return;
  }

  if (input.recoveryCode !== undefined) {
    await totpService.consumeRecoveryCode(
      userId,
      input.recoveryCode,
      entityManager,
    );
  }
}
