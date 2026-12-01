import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { PasswordResetTokenEntity } from './entities/password-reset-token.entity.js';
import { UserCredentialEntity } from './entities/user-credential.entity.js';
import { PasswordResetTokenRepository } from './repositories/password-reset-token.repository.js';
import { UserCredentialRepository } from './repositories/user-credential.repository.js';
import { CredentialVerificationService } from './services/credential-verification.service.js';
import { PasswordResetCleanupService } from './services/password-reset-cleanup.service.js';
import { RedisModule } from '@infrastructure/redis/redis.module.js';

@Module({
  imports: [
    CryptoModule,
    TypeOrmModule.forFeature([UserCredentialEntity, PasswordResetTokenEntity]),
    RedisModule,
  ],
  providers: [
    UserCredentialRepository,
    PasswordResetTokenRepository,
    CredentialVerificationService,
    PasswordResetCleanupService,
  ],
  exports: [
    UserCredentialRepository,
    PasswordResetTokenRepository,
    CredentialVerificationService,
  ],
})
export class CredentialsModule {}
