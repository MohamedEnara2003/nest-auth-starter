import { Module } from '@nestjs/common';
import { UsersService } from './users.service.js';
import { UsersController } from './users.controller.js';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserEntity } from './entities/user.entity.js';
import { UserRepository } from './repositories/user.repository.js';
import { SessionsModule } from '@modules/sessions/sessions.module.js';
import { CredentialsModule } from '@modules/credentials/credentials.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { OtpModule } from '@modules/otp/otp.module.js';
import { OAuthModule } from '@modules/oauth/oauth.module.js';
import { TotpModule } from '@modules/totp/totp.module.js';
import { AuditModule } from '@modules/audit/audit.module.js';
import { MailModule } from '@infrastructure/mail/mail.module.js';
import { LegacyTwoFactorResetNotifier } from './services/legacy-two-factor-reset-notifier.service.js';
import { UserSecurityService } from './services/user-security.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([UserEntity]),
    SessionsModule,
    CredentialsModule,
    DatabaseModule,
    CryptoModule,
    OtpModule,
    OAuthModule,
    TotpModule,
    AuditModule,
    MailModule,
  ],
  controllers: [UsersController],
  providers: [
    UsersService,
    UserSecurityService,
    LegacyTwoFactorResetNotifier,
    UserRepository,
  ],
  exports: [UsersService],
})
export class UsersModule {}
