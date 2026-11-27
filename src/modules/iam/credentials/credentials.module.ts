import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { PasswordResetTokenEntity } from './entities/password-reset-token.entity.js';
import { UserCredentialEntity } from './entities/user-credential.entity.js';
import { PasswordResetTokenRepository } from './repositories/password-reset-token.repository.js';
import { UserCredentialRepository } from './repositories/user-credential.repository.js';
import { CredentialVerificationService } from './services/credential-verification.service.js';

@Module({
  imports: [
    CryptoModule,
    TypeOrmModule.forFeature([UserCredentialEntity, PasswordResetTokenEntity]),
  ],
  providers: [
    UserCredentialRepository,
    PasswordResetTokenRepository,
    CredentialVerificationService,
  ],
  exports: [
    UserCredentialRepository,
    PasswordResetTokenRepository,
    CredentialVerificationService,
  ],
})
export class CredentialsModule {}
