import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AuthThrottle } from '@common/decorators/auth-throttle.decorator.js';
import { CurrentUser } from '@common/decorators/current-user.decorator.js';
import { ResponseMessage } from '@common/decorators/response-message.decorator.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import { OAuthProviderParamDto } from '@modules/oauth/dtos/oauth-provider-param.dto.js';
import { DeleteAccountDto } from './dtos/delete-account.dto.js';
import { DisableTwoFactorDto } from './dtos/disable-two-factor.dto.js';
import { OAuthReauthenticateDto } from './dtos/oauth-reauthenticate.dto.js';
import { ReauthenticateWithTotpDto } from './dtos/reauthenticate-totp.dto.js';
import { ReauthenticateDto } from './dtos/reauthenticate.dto.js';
import { RequestEmailChangeDto } from './dtos/request-email-change.dto.js';
import { UpdateProfileDto } from './dtos/update-profile.dto.js';
import { VerificationCodeDto } from './dtos/verification-code.dto.js';
import { UserSecurityService } from './services/user-security.service.js';
import { UsersService } from './users.service.js';

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly userSecurity: UserSecurityService,
    private readonly cookieService: CookieService,
  ) {}

  @Get('me')
  @ResponseMessage('response.users.profileRetrieved')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  getProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.getProfile(user.userId);
  }

  @Patch('me')
  @ResponseMessage('response.users.profileUpdated')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.usersService.updateProfile(user.userId, dto);
  }

  @Delete('me')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.accountDeleted')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  async deleteAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.usersService.deleteAccount(user.userId, dto);
    this.cookieService.clearRefreshToken(reply);
  }

  @Post('me/email-change/request')
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('response.users.emailChangeRequested')
  @AuthThrottle('authSensitiveIp', 'authOtpIp', 'authSensitiveIdentifier')
  requestEmailChange(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RequestEmailChangeDto,
  ) {
    return this.userSecurity.requestEmailChange(user.userId, dto);
  }

  @Post('me/email-change/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('response.users.emailChangeResent')
  @AuthThrottle('authSensitiveIp', 'authOtpIp', 'authSensitiveIdentifier')
  resendEmailChange(@CurrentUser() user: AuthenticatedUser) {
    return this.userSecurity.resendEmailChange(user.userId);
  }

  @Post('me/email-change/confirm')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.emailChanged')
  @AuthThrottle('authOtpVerifyIp', 'authSensitiveIdentifier')
  confirmEmailChange(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: VerificationCodeDto,
  ) {
    return this.userSecurity.confirmEmailChange(user, dto.code);
  }

  @Post('me/2fa/enable/request')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.twoFactorSetupInitiated')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  requestTotpEnrollment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ReauthenticateDto,
  ) {
    return this.userSecurity.requestTotpEnrollment(user.userId, dto.password);
  }

  @Patch('me/2fa/enable/confirm')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.twoFactorEnabled')
  @AuthThrottle('authOtpVerifyIp', 'authSensitiveIdentifier')
  confirmTotpEnrollment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: VerificationCodeDto,
  ) {
    return this.userSecurity.confirmTotpEnrollment(user.userId, dto.code);
  }

  @Patch('me/2fa/disable')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.twoFactorDisabled')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  disableTotp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DisableTwoFactorDto,
  ) {
    return this.userSecurity.disableTotp(user, dto);
  }

  @Get('me/2fa/recovery-codes/status')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.recoveryCodesRetrieved')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  getRecoveryCodesStatus(@CurrentUser() user: AuthenticatedUser) {
    return this.userSecurity.getRecoveryCodesStatus(user.userId);
  }

  @Post('me/2fa/recovery-codes/regenerate')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.recoveryCodesRegenerated')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  regenerateRecoveryCodes(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ReauthenticateWithTotpDto,
  ) {
    return this.userSecurity.regenerateRecoveryCodes(user.userId, dto);
  }

  @Get('me/oauth')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.linkedAccountsRetrieved')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  getLinkedAccounts(@CurrentUser() user: AuthenticatedUser) {
    return this.userSecurity.listLinkedAccounts(user.userId);
  }

  @Post('me/oauth/:provider/link/start')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.oauthLinkInitiated')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  startOAuthLink(
    @CurrentUser() user: AuthenticatedUser,
    @Param() params: OAuthProviderParamDto,
    @Body() dto: OAuthReauthenticateDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.userSecurity.startOAuthLink(
      user.userId,
      params.provider,
      dto,
      reply,
    );
  }

  @Delete('me/oauth/:provider')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.oauthUnlinked')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  unlinkAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Param() params: OAuthProviderParamDto,
    @Body() dto: OAuthReauthenticateDto,
  ) {
    return this.userSecurity.unlinkOAuthAccount(user, params.provider, dto);
  }
}
