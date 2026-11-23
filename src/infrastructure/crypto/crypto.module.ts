import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PepperService } from './services/pepper.service.js';
import { HashingService } from './services/hashing.service.js';
import { Argon2Service } from './services/argon2.service.js';
import { EncryptionService } from './services/encryption.service.js';

@Module({
  imports: [ConfigModule],
  providers: [PepperService, Argon2Service, HashingService, EncryptionService],
  exports: [HashingService, PepperService, EncryptionService],
})
export class CryptoModule {}