import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { RedisModule } from '@infrastructure/redis/redis.module.js';
import { UserOAuthAccountEntity } from './entities/user-oauth-account.entity.js';
import { UserOAuthAccountRepository } from './repositories/user-oauth-account.repository.js';
import { GoogleOidcClientService } from './services/google-oidc-client.service.js';
import { OAuthAccountService } from './services/oauth-account.service.js';
import { OAuthStateService } from './services/oauth-state.service.js';

@Module({
  imports: [
    CryptoModule,
    RedisModule,
    DatabaseModule,
    TypeOrmModule.forFeature([UserOAuthAccountEntity]),
  ],
  providers: [
    UserOAuthAccountRepository,
    GoogleOidcClientService,
    OAuthStateService,
    OAuthAccountService,
  ],
  exports: [
    UserOAuthAccountRepository,
    GoogleOidcClientService,
    OAuthStateService,
    OAuthAccountService,
  ],
})
export class OAuthModule {}
