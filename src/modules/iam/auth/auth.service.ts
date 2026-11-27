import type { IDeviceInfo } from '@common/types/device.model.js';
import type { IGeoInfo } from '@common/types/geo.model.js';
import { Injectable } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { OAuthExchangeDto } from '@modules/iam/oauth/dtos/oauth-exchange.dto.js';
import type { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import { CompleteSignupDto } from './dtos/signup.dto.js';
import { LoginDto } from './dtos/login.dto.js';
import { LoginService } from './services/login.service.js';
import { OAuthAuthService } from './services/oauth-auth.service.js';
import { RefreshService } from './services/refresh.service.js';
import type { SessionTokenResult } from './interfaces/auth-session.interface.js';
import { SignupService } from './services/signup.service.js';
import type { LoginResult } from './interfaces/login.interface.js';
import type {
  VerifyLoginDto,
  VerifyLoginRecoveryDto,
} from './dtos/login-challenge.dto.js';
import type {
  ConfirmPasswordResetDto,
  ValidatePasswordResetDto,
} from './dtos/password-reset.dto.js';
import type { ChangePasswordDto } from './dtos/change-password.dto.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { PasswordManagementService } from './services/password-management.service.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly signupService: SignupService,
    private readonly loginService: LoginService,
    private readonly refreshService: RefreshService,
    private readonly passwordManagement: PasswordManagementService,
    private readonly oauthAuthService: OAuthAuthService,
  ) {}

  signupStart(email: string) {
    return this.signupService.signupStart(email);
  }

  signupResend(email: string) {
    return this.signupService.signupResend(email);
  }

  signupVerify(
    email: string,
    code: string,
    userAgent: string,
    reply: FastifyReply,
  ): Promise<void> {
    return this.signupService.signupVerify(email, code, userAgent, reply);
  }

  signupComplete(
    dto: CompleteSignupDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<SessionTokenResult> {
    return this.signupService.signupComplete(dto, deviceInfo, reply);
  }

  login(
    dto: LoginDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<LoginResult> {
    return this.loginService.login(dto, deviceInfo, reply);
  }

  verifyLogin(
    dto: VerifyLoginDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<SessionTokenResult> {
    return this.loginService.verifyLogin(dto, deviceInfo, reply);
  }

  verifyLoginRecovery(
    dto: VerifyLoginRecoveryDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<SessionTokenResult> {
    return this.loginService.verifyLoginRecovery(dto, deviceInfo, reply);
  }

  refresh(reply: FastifyReply): Promise<SessionTokenResult> {
    return this.refreshService.refresh(reply);
  }

  logout(sessionId: string, reply: FastifyReply): Promise<void> {
    return this.refreshService.logout(sessionId, reply);
  }

  requestPasswordReset(email: string) {
    return this.passwordManagement.requestPasswordReset(email);
  }

  validatePasswordReset(dto: ValidatePasswordResetDto) {
    return this.passwordManagement.validatePasswordReset(dto.token);
  }

  confirmPasswordReset(dto: ConfirmPasswordResetDto) {
    return this.passwordManagement.confirmPasswordReset(dto);
  }

  changePassword(user: AuthenticatedUser, dto: ChangePasswordDto) {
    return this.passwordManagement.changePassword(user, dto);
  }

  authorizeOAuth(provider: OAuthProvider, reply: FastifyReply): Promise<void> {
    return this.oauthAuthService.authorize(provider, reply);
  }

  completeOAuthCallback(
    provider: OAuthProvider,
    request: FastifyRequest,
    deviceInfo: IDeviceInfo,
    geo: IGeoInfo,
    reply: FastifyReply,
  ): Promise<void> {
    return this.oauthAuthService.callback(
      provider,
      request,
      deviceInfo,
      geo,
      reply,
    );
  }

  exchangeOAuthCode(
    dto: OAuthExchangeDto,
    deviceInfo: IDeviceInfo,
    reply: FastifyReply,
  ): Promise<LoginResult> {
    return this.oauthAuthService.exchange(dto, deviceInfo, reply);
  }
}
