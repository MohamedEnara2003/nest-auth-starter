import { Module } from '@nestjs/common';
import { AuthAuditModule } from './auth-audit/auth-audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CredentialsModule } from './credentials/credentials.module.js';
import { OAuthModule } from './oauth/oauth.module.js';
import { OtpModule } from './otp/otp.module.js';
import { SessionsModule } from './sessions/sessions.module.js';
import { TotpModule } from './totp/totp.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    AuthAuditModule,
    CredentialsModule,
    OtpModule,
    TotpModule,
    OAuthModule,
    SessionsModule,
    UsersModule,
    AuthModule,
  ],
  exports: [AuthModule, UsersModule],
})
export class IamModule {}
