import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { UserRecoveryCodeEntity } from './entities/user-recovery-code.entity.js';
import { UserTotpCredentialEntity } from './entities/user-totp-credential.entity.js';
import { UserRecoveryCodeRepository } from './repositories/user-recovery-code.repository.js';
import { UserTotpCredentialRepository } from './repositories/user-totp-credential.repository.js';
import { TotpCryptoService } from './services/totp-crypto.service.js';
import { TotpService } from './services/totp.service.js';

@Module({
  imports: [
    CryptoModule,
    DatabaseModule,
    TypeOrmModule.forFeature([
      UserTotpCredentialEntity,
      UserRecoveryCodeEntity,
    ]),
  ],
  providers: [
    UserTotpCredentialRepository,
    UserRecoveryCodeRepository,
    TotpCryptoService,
    TotpService,
  ],
  exports: [TotpService],
})
export class TotpModule {}
