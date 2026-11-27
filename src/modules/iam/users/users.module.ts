import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { MailModule } from '@infrastructure/mail/mail.module.js';
import { AuthAuditModule } from '@modules/iam/auth-audit/auth-audit.module.js';
import { CredentialsModule } from '@modules/iam/credentials/credentials.module.js';
import { OAuthModule } from '@modules/iam/oauth/oauth.module.js';
import { OtpModule } from '@modules/iam/otp/otp.module.js';
import { SessionsModule } from '@modules/iam/sessions/sessions.module.js';
import { TotpModule } from '@modules/iam/totp/totp.module.js';
import { AdminUsersController } from './controllers/admin-users.controller.js';
import { UsersController } from './controllers/users.controller.js';
import { UserEntity } from './entities/user.entity.js';
import { UserRepository } from './repositories/user.repository.js';
import { AdminUsersService } from './services/admin-users.service.js';
import { LegacyTwoFactorResetNotifier } from './services/legacy-two-factor-reset-notifier.service.js';
import { UserSecurityService } from './services/user-security.service.js';
import { UsersService } from './users.service.js';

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
    AuthAuditModule,
    MailModule,
  ],
  controllers: [UsersController, AdminUsersController],
  providers: [
    UsersService,
    AdminUsersService,
    UserSecurityService,
    LegacyTwoFactorResetNotifier,
    UserRepository,
  ],
  exports: [UsersService],
})
export class UsersModule {}
