import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { UserCredentialEntity } from './entities/user-credential.entity.js';
import { UserCredentialRepository } from './repositories/user-credential.repository.js';
import { CredentialVerificationService } from './services/credential-verification.service.js';

@Module({
  imports: [CryptoModule, TypeOrmModule.forFeature([UserCredentialEntity])],
  providers: [UserCredentialRepository, CredentialVerificationService],
  exports: [UserCredentialRepository, CredentialVerificationService],
})
export class CredentialsModule {}
