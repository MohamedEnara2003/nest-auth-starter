import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@config/config.module.js';
import { CommonModule } from '@common/common.module.js';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { RedisModule } from '@infrastructure/redis/redis.module.js';
import { UserCredentialEntity } from '@modules/iam/credentials/entities/user-credential.entity.js';
import { UserEntity } from '@modules/iam/users/entities/user.entity.js';
import { UserSessionEntity } from '@modules/iam/sessions/entities/user-session.entity.js';
import { SessionRevocationWriter } from '@modules/iam/sessions/services/session-revocation-writer.service.js';
import { SuperAdminInitializer } from './super-admin-initializer.service.js';

@Module({
  imports: [
    ConfigModule,
    CommonModule,
    DatabaseModule,
    CryptoModule,
    RedisModule,
    TypeOrmModule.forFeature([
      UserEntity,
      UserCredentialEntity,
      UserSessionEntity,
    ]),
  ],
  providers: [SuperAdminInitializer, SessionRevocationWriter],
})
export class SuperAdminInitializationModule {}
