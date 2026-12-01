import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MailModule } from '@infrastructure/mail/mail.module.js';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { OtpModule } from '@modules/iam/otp/otp.module.js';
import { OAuthModule } from '@modules/iam/oauth/oauth.module.js';
import { TotpModule } from '@modules/iam/totp/totp.module.js';
import { UsersModule } from '@modules/iam/users/users.module.js';
import { SessionsModule } from '@modules/iam/sessions/sessions.module.js';
import { CredentialsModule } from '@modules/iam/credentials/credentials.module.js';
import { AuthAuditModule } from '@modules/iam/auth-audit/auth-audit.module.js';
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
import { CaptchaModule } from '@infrastructure/captcha/captcha.module.js';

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
    AuthAuditModule,
    DatabaseModule,
    CaptchaModule,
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
  ],
  exports: [AuthService, CookieCsrfGuard, AccessTokenGuard],
})
export class AuthModule {}
