import { HashingService } from '@infrastructure/crypto/services/hashing.service.js';
import { Injectable } from '@nestjs/common';
import type { UserCredentialEntity } from '../entities/user-credential.entity.js';
import { UserCredentialRepository } from '../repositories/user-credential.repository.js';

@Injectable()
export class CredentialVerificationService {
  constructor(
    private readonly credentials: UserCredentialRepository,
    private readonly hashing: HashingService,
  ) {}

  async verifyPassword(
    userId: string,
    password: string,
  ): Promise<UserCredentialEntity | null> {
    const credential = await this.credentials.findByUserId(userId);
    if (!credential) return null;

    const { valid } = await this.hashing.verifyCredential(password, credential);
    return valid ? credential : null;
  }
}
