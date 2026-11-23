import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MailModule } from '@infrastructure/mail/mail.module.js';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PasswordResetTokenEntity } from './entities/password-reset-token.entity.js';
import { PasswordResetTokenRepository } from './repositories/password-reset-token.repository.js';
import { OtpModule } from '@modules/otp/otp.module.js';
import { OAuthModule } from '@modules/oauth/oauth.module.js';
import { TotpModule } from '@modules/totp/totp.module.js';
import { UsersModule } from '@modules/users/users.module.js';
import { SessionsModule } from '@modules/sessions/sessions.module.js';
import { CredentialsModule } from '@modules/credentials/credentials.module.js';
import { AuditModule } from '@modules/audit/audit.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { AccessTokenGuard } from './guards/access-token.guard.js';
import { CookieCsrfGuard } from './guards/cookie-csrf.guard.js';
import { LoginAttemptService } from './services/login-attempt.service.js';
import { AuthSessionIssuer } from './services/auth-session-issuer.service.js';
import { LoginService } from './services/login.service.js';
import { SignupService } from './services/signup.service.js';
import { RefreshService } from './services/refresh.service.js';
import { LoginChallengeService } from './services/login-challenge.service.js';
import { OAuthAuthService } from './services/oauth-auth.service.js';
import { PasswordManagementService } from './services/password-management.service.js';

@Module({
  imports: [
    CryptoModule,
    MailModule,
    OtpModule,
    OAuthModule,
    TotpModule,
    UsersModule,
    SessionsModule,
    CredentialsModule,
    AuditModule,
    DatabaseModule,
    TypeOrmModule.forFeature([PasswordResetTokenEntity]),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    AuthSessionIssuer,
    LoginService,
    LoginChallengeService,
    OAuthAuthService,
    PasswordManagementService,
    SignupService,
    RefreshService,
    LoginAttemptService,
    AccessTokenGuard,
    CookieCsrfGuard,

    PasswordResetTokenRepository,
  ],
  exports: [AuthService, CookieCsrfGuard, AccessTokenGuard],
})
export class AuthModule {}
