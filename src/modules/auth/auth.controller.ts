import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AgentInfo } from '@common/decorators/agent-info.decorator.js';
import { Geo } from '@common/decorators/geo.decorator.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import type { IGeoInfo } from '@common/types/geo.model.js';
import {
  ResponseMessage,
  SkipResponseWrap,
} from '@common/decorators/response-message.decorator.js';
import { OAuthExchangeDto } from '@modules/oauth/dtos/oauth-exchange.dto.js';
import { OAuthProviderParamDto } from '@modules/oauth/dtos/oauth-provider-param.dto.js';
import { ChangePasswordDto } from './dtos/change-password.dto.js';
import {
  VerifyLoginDto,
  VerifyLoginRecoveryDto,
} from './dtos/login-challenge.dto.js';
import { LoginDto } from './dtos/login.dto.js';
import {
  ConfirmPasswordResetDto,
  RequestPasswordResetDto,
  ValidatePasswordResetDto,
} from './dtos/password-reset.dto.js';
import {
  CompleteSignupDto,
  ResendSignupDto,
  SignupStartDto,
  VerifySignupDto,
} from './dtos/signup.dto.js';
import { AuthService } from './auth.service.js';
import { Public } from '@common/decorators/public.decorator.js';
import { CurrentUser } from '@common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { AuthThrottle } from '@common/decorators/auth-throttle.decorator.js';
import { ResponseMessageResult } from '@common/types/response.model.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.login')
  @AuthThrottle('authLoginIp', 'authLoginIdentifier')
  async login(
    @Body() dto: LoginDto,
    @AgentInfo() agentInfo: IDeviceInfo,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.authService.login(dto, agentInfo, reply);
    return new ResponseMessageResult(
      result,
      'requiresVerification' in result && result.requiresVerification
        ? 'response.auth.loginChallengeIssued'
        : 'response.auth.login',
    );
  }

  @Post('login/verify')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.loginVerified')
  @AuthThrottle('authOtpVerifyIp', 'authChallengeIdentifier')
  verifyLogin(
    @Body() dto: VerifyLoginDto,
    @AgentInfo() agentInfo: IDeviceInfo,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.authService.verifyLogin(dto, agentInfo, reply);
  }

  @Post('login/recovery')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.loginVerified')
  @AuthThrottle('authOtpVerifyIp', 'authChallengeIdentifier')
  verifyLoginRecovery(
    @Body() dto: VerifyLoginRecoveryDto,
    @AgentInfo() agentInfo: IDeviceInfo,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.authService.verifyLoginRecovery(dto, agentInfo, reply);
  }

  @Post('refresh')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.tokensRefreshed')
  @AuthThrottle('authRefreshIp')
  refresh(@Res({ passthrough: true }) reply: FastifyReply) {
    return this.authService.refresh(reply);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthThrottle('authSessionsIp')
  logout(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.authService.logout(user.sessionId, reply);
  }

  @Post('signup/start')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('response.auth.signupStarted')
  @AuthThrottle('authSignupIp', 'authSignupIdentifier')
  startSignup(@Body() { email }: SignupStartDto) {
    return this.authService.signupStart(email);
  }

  @Post('signup/verify')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.signupVerified')
  @AuthThrottle('authOtpVerifyIp', 'authOtpVerifyIdentifier')
  verifySignup(
    @Body() { email, code }: VerifySignupDto,
    @AgentInfo() agentInfo: IDeviceInfo,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.authService.signupVerify(
      email,
      code,
      agentInfo.userAgent,
      reply,
    );
  }

  @Post('signup/resend')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('response.auth.signupResent')
  @AuthThrottle('authSignupIp', 'authSignupIdentifier')
  resendSignup(@Body() { email }: ResendSignupDto) {
    return this.authService.signupResend(email);
  }

  @Post('signup/complete')
  @Public()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('response.auth.signupCompleted')
  @AuthThrottle('authOtpIp', 'authOtpIdentifier')
  completeSignup(
    @Body() dto: CompleteSignupDto,
    @AgentInfo() agentInfo: IDeviceInfo,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.authService.signupComplete(dto, agentInfo, reply);
  }

  @Post('password-reset/request')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('response.auth.passwordResetRequested')
  @AuthThrottle('authPasswordResetIp', 'authPasswordResetIdentifier')
  requestPasswordReset(@Body() { email }: RequestPasswordResetDto) {
    return this.authService.requestPasswordReset(email);
  }

  @Post('password-reset/validate')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.passwordResetValidated')
  @AuthThrottle('authPasswordResetIp', 'authResetTokenIdentifier')
  validatePasswordReset(@Body() dto: ValidatePasswordResetDto) {
    return this.authService.validatePasswordReset(dto);
  }

  @Post('password-reset/confirm')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.passwordChanged')
  @AuthThrottle('authPasswordResetIp', 'authResetTokenIdentifier')
  confirmPasswordReset(@Body() dto: ConfirmPasswordResetDto) {
    return this.authService.confirmPasswordReset(dto);
  }

  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.passwordChanged')
  @AuthThrottle('authPasswordChangeIp', 'authSensitiveIdentifier')
  changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.authService.changePassword(user, dto);
  }

  @Get('oauth/:provider/authorize')
  @Public()
  @SkipResponseWrap()
  @AuthThrottle('authOAuthIp')
  authorizeOAuth(
    @Param() params: OAuthProviderParamDto,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    return this.authService.authorizeOAuth(params.provider, reply);
  }

  @Get('oauth/:provider/callback')
  @Public()
  @SkipResponseWrap()
  @AuthThrottle('authOAuthIp')
  completeOAuth(
    @Param() params: OAuthProviderParamDto,
    @Req() request: FastifyRequest,
    @AgentInfo() agentInfo: IDeviceInfo,
    @Geo() geo: IGeoInfo,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    return this.authService.completeOAuthCallback(
      params.provider,
      request,
      agentInfo,
      geo,
      reply,
    );
  }

  @Post('oauth/exchange')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.login')
  @AuthThrottle('authOAuthIp')
  async exchangeOAuth(
    @Body() dto: OAuthExchangeDto,
    @AgentInfo() agentInfo: IDeviceInfo,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.authService.exchangeOAuthCode(
      dto,
      agentInfo,
      reply,
    );
    return new ResponseMessageResult(
      result,
      'requiresVerification' in result && result.requiresVerification
        ? 'response.auth.loginChallengeIssued'
        : 'response.auth.login',
    );
  }
}
