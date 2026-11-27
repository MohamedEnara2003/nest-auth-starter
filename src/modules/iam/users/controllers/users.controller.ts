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
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { AuthThrottle } from '@common/decorators/auth-throttle.decorator.js';
import { CurrentUser } from '@common/decorators/current-user.decorator.js';
import { ResponseMessage } from '@common/decorators/response-message.decorator.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import {
  ApiOriginCsrfHeader,
  ApiStandardErrorResponse,
  ApiWrappedNullResponse,
  ApiWrappedResponse,
  RETRY_AFTER_RESPONSE_HEADER,
} from '@common/swagger/api-envelope.decorator.js';
import { AcceptedOperationResponseDto } from '@common/swagger/swagger-response.dto.js';
import {
  SWAGGER_BEARER_AUTH,
  SWAGGER_TAGS,
} from '@common/swagger/swagger.constants.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import { OAuthProviderParamDto } from '@modules/iam/oauth/dtos/oauth-provider-param.dto.js';
import { DeleteAccountDto } from '../dtos/delete-account.dto.js';
import { DisableTwoFactorDto } from '../dtos/disable-two-factor.dto.js';
import { OAuthReauthenticateDto } from '../dtos/oauth-reauthenticate.dto.js';
import { ReauthenticateWithTotpDto } from '../dtos/reauthenticate-totp.dto.js';
import { ReauthenticateDto } from '../dtos/reauthenticate.dto.js';
import { RequestEmailChangeDto } from '../dtos/request-email-change.dto.js';
import { UpdateProfileDto } from '../dtos/update-profile.dto.js';
import {
  EmailChangedResponseDto,
  LinkedOAuthAccountsResponseDto,
  OAuthLinkStartResponseDto,
  RecoveryCodesResponseDto,
  RecoveryCodesStatusResponseDto,
  TotpSetupResponseDto,
  UserProfileResponseDto,
} from '../dtos/user-response.dto.js';
import { VerificationCodeDto } from '../dtos/verification-code.dto.js';
import { UserSecurityService } from '../services/user-security.service.js';
import { UsersService } from '../users.service.js';

@ApiTags(SWAGGER_TAGS.USERS)
@ApiBearerAuth(SWAGGER_BEARER_AUTH)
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
  @ApiOperation({
    summary: 'Get the authenticated user profile',
    description:
      'Returns the current user’s profile (`id`, `email`, `displayName`, `locale`, `role`, `status`, `twoFactorEnabled`, `hasPassword`, `createdAt`). `hasPassword` indicates whether a local password credential exists (`false` for OAuth-only accounts until set via password reset).',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'User profile retrieved successfully.',
    model: UserProfileResponseDto,
    messageExample: 'Profile retrieved successfully.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Missing/expired/revoked Bearer access token (`AUTH_TOKEN_INVALID`) or suspended account (`AUTH_ACCOUNT_SUSPENDED`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_ACCOUNT_SUSPENDED,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Account does not exist or has been soft-deleted.',
    errorCode: ErrorCode.RESOURCE_NOT_FOUND,
    messageExample: 'The requested resource was not found.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'User endpoint rate limit exceeded (`authUserIp` / `authUserIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me',
  })
  getProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.getProfile(user.userId);
  }

  @Patch('me')
  @ResponseMessage('response.users.profileUpdated')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Update the authenticated user profile',
    description:
      'Partially updates `displayName` and/or `locale` (`en` | `ar`) for the authenticated active user and returns the updated `UserProfileResponseDto`. Sending an empty JSON object `{}` is a safe no-op that returns the current profile.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'User profile updated successfully.',
    model: UserProfileResponseDto,
    messageExample: 'Profile updated successfully.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Invalid `displayName` format or unsupported `locale`.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/users/me',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Missing/expired/revoked Bearer access token or suspended account (`AUTH_ACCOUNT_SUSPENDED`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_ACCOUNT_SUSPENDED,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Account does not exist or has been soft-deleted.',
    errorCode: ErrorCode.RESOURCE_NOT_FOUND,
    messageExample: 'The requested resource was not found.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'User endpoint rate limit exceeded (`authUserIp` / `authUserIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me',
  })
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
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Soft-delete the authenticated user account',
    description:
      'Requires current `password` (plus `code` XOR `recoveryCode` when `twoFactorEnabled` is `true`). Marks the user `deleted`, removes all TOTP credentials, recovery codes, and linked OAuth accounts, revokes all active sessions in PostgreSQL and Redis, and clears the HttpOnly refresh cookie.',
  })
  @ApiWrappedNullResponse({
    status: HttpStatus.OK,
    description:
      'Account soft-deleted (`data: null`), all sessions revoked, and refresh cookie cleared.',
    messageExample: 'Account deleted successfully.',
    pathExample: '/api/v1/users/me',
    headers: {
      'Set-Cookie': {
        description: 'Clears the HttpOnly refresh token cookie.',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Invalid payload, missing/both 2FA step-up fields (`VALIDATION_FAILED`), or invalid 2FA code (`OTP_INVALID`).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/users/me',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Missing/expired Bearer token (`AUTH_TOKEN_INVALID`) or wrong `password` / no local password (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'Sensitive rate limit or 2FA step-up lockout exceeded (`Retry-After` set on 2FA lockout).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me',
  })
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
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Initiate a verified primary email address change',
    description:
      'Reauthenticates the user with `password` (and `code` XOR `recoveryCode` when `twoFactorEnabled` is `true`). Rejects changing to the user’s own current email with `409 Conflict` (`AUTH_EMAIL_ALREADY_EXISTS`). If the target email belongs to another account, returns `202 Accepted` (`{ accepted: true }`) without sending an OTP to prevent cross-account email enumeration; otherwise stores pending state in Redis (`OTP_EXPIRATION_TIME`) and sends a 6-digit OTP to the new email.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.ACCEPTED,
    description: 'Email change verification workflow accepted.',
    model: AcceptedOperationResponseDto,
    messageExample: 'Email change verification code sent.',
    pathExample: '/api/v1/users/me/email-change/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Invalid email/password, missing/both 2FA fields (`VALIDATION_FAILED`), or invalid 2FA code (`OTP_INVALID`).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/users/me/email-change/request',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Invalid Bearer token or incorrect `password` (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/email-change/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me/email-change/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description: 'Target `email` is identical to the caller’s current email.',
    errorCode: ErrorCode.AUTH_EMAIL_ALREADY_EXISTS,
    messageExample: 'The request conflicts with the current resource state.',
    pathExample: '/api/v1/users/me/email-change/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'OTP cooldown/resend limit, 2FA lockout, or throttle exceeded (`Retry-After` header included on OTP/2FA cooldown/lockout).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me/email-change/request',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store or mail queue is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/email-change/request',
  })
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
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Resend the OTP for an active pending email-change request',
    description:
      'Sends a fresh 6-digit OTP to the pending target email stored in Redis from `POST /api/v1/users/me/email-change/request` (subject to OTP cooldown and resend window limits).',
  })
  @ApiWrappedResponse({
    status: HttpStatus.ACCEPTED,
    description: 'Email change verification OTP resent.',
    model: AcceptedOperationResponseDto,
    messageExample: 'Email change verification code resent.',
    pathExample: '/api/v1/users/me/email-change/resend',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'No active pending email-change operation exists (`OTP_INVALID`).',
    errorCode: ErrorCode.OTP_INVALID,
    messageExample: 'The verification code is invalid.',
    pathExample: '/api/v1/users/me/email-change/resend',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/email-change/resend',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me/email-change/resend',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'OTP resend cooldown (`SHORT_COOLDOWN_TIME`), resend cap (`MAX_RESEND_COUNT`), or throttle exceeded.',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample:
      'Please wait 60 seconds before requesting another verification code.',
    pathExample: '/api/v1/users/me/email-change/resend',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store or mail queue is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/email-change/resend',
  })
  resendEmailChange(@CurrentUser() user: AuthenticatedUser) {
    return this.userSecurity.resendEmailChange(user.userId);
  }

  @Post('me/email-change/confirm')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.emailChanged')
  @AuthThrottle('authOtpVerifyIp', 'authSensitiveIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Confirm pending email change with the 6-digit OTP',
    description:
      'Verifies the 6-digit OTP sent to the pending email, updates `users.email`, revokes all **other** sessions while keeping the current session active, and enqueues security notifications to both the previous and new email addresses.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Primary email address updated.',
    model: EmailChangedResponseDto,
    messageExample: 'Email address changed successfully.',
    pathExample: '/api/v1/users/me/email-change/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Malformed `code` (`VALIDATION_FAILED`), missing/expired pending state (`OTP_INVALID`), or invalid/expired OTP (`OTP_INVALID` / `OTP_EXPIRED`).',
    errorCode: [
      ErrorCode.VALIDATION_FAILED,
      ErrorCode.OTP_INVALID,
      ErrorCode.OTP_EXPIRED,
    ],
    messageExample: 'The verification code is invalid.',
    pathExample: '/api/v1/users/me/email-change/confirm',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/email-change/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me/email-change/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description: 'Pending email was claimed concurrently by another account.',
    errorCode: ErrorCode.AUTH_EMAIL_ALREADY_EXISTS,
    messageExample: 'The request conflicts with the current resource state.',
    pathExample: '/api/v1/users/me/email-change/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'OTP verification retry lockout (`LONG_COOLDOWN_TIME`, includes `Retry-After`) or throttle exceeded.',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample:
      'Too many incorrect verification attempts. Try again in 3600 seconds.',
    pathExample: '/api/v1/users/me/email-change/confirm',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/email-change/confirm',
  })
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
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Start TOTP two-factor authentication enrollment',
    description:
      'Reauthenticates the user with `password`, generates an AES-256-GCM encrypted pending TOTP secret in Redis (`TOTP_SETUP_TTL_SECONDS`, default `600s`), and returns the Base32 `secret`, `otpauthUri`, and PNG `qrCodeDataUrl`. 2FA is **not** active until confirmed via `PATCH /api/v1/users/me/2fa/enable/confirm`.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Pending TOTP secret and QR code generated.',
    model: TotpSetupResponseDto,
    messageExample: 'Two-factor setup initiated successfully.',
    pathExample: '/api/v1/users/me/2fa/enable/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Invalid `password` format.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/users/me/2fa/enable/request',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Invalid Bearer token or wrong `password` (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/2fa/enable/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me/2fa/enable/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description: 'TOTP two-factor authentication is already enabled on this account.',
    errorCode: ErrorCode.TWO_FACTOR_ALREADY_ENABLED,
    messageExample: 'Two-factor authentication is already enabled.',
    pathExample: '/api/v1/users/me/2fa/enable/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'Sensitive operation rate limit exceeded (`authSensitiveIp` / `authSensitiveIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me/2fa/enable/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/2fa/enable/request',
  })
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
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Confirm TOTP 2FA enrollment and receive 10 recovery codes',
    description:
      'Verifies a 6-digit TOTP `code` against the pending setup secret in Redis, persists the encrypted TOTP credential, enables `twoFactorEnabled = true`, generates 10 single-use recovery codes (`XXXX-XXXX-XXXX-XXXX`), and enqueues a security notice email. Store `recoveryCodes` immediately — they are never returned again unless regenerated.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'TOTP 2FA enabled and 10 single-use recovery codes returned.',
    model: RecoveryCodesResponseDto,
    messageExample: 'Two-factor authentication enabled successfully.',
    pathExample: '/api/v1/users/me/2fa/enable/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Malformed `code` (`VALIDATION_FAILED`), expired/uninitiated pending setup (`TWO_FACTOR_SETUP_EXPIRED`), or invalid TOTP code (`OTP_INVALID`).',
    errorCode: [
      ErrorCode.VALIDATION_FAILED,
      ErrorCode.TWO_FACTOR_SETUP_EXPIRED,
      ErrorCode.OTP_INVALID,
    ],
    messageExample:
      'Two-factor setup has expired or has not been initiated. Request a new setup code.',
    pathExample: '/api/v1/users/me/2fa/enable/confirm',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/2fa/enable/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me/2fa/enable/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description: 'TOTP 2FA is already enabled (`TWO_FACTOR_ALREADY_ENABLED`).',
    errorCode: ErrorCode.TWO_FACTOR_ALREADY_ENABLED,
    messageExample: 'Two-factor authentication is already enabled.',
    pathExample: '/api/v1/users/me/2fa/enable/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'TOTP verification locked out (`TOTP_LOCK_SECONDS`, includes `Retry-After`) or throttle exceeded.',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample:
      'Too many incorrect verification attempts. Try again in 900 seconds.',
    pathExample: '/api/v1/users/me/2fa/enable/confirm',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/2fa/enable/confirm',
  })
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
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Disable TOTP two-factor authentication',
    description:
      'Requires `password` plus **either** a 6-digit TOTP `code` **or** a `recoveryCode` (`code` XOR `recoveryCode`). Deletes the TOTP credential and all recovery codes, sets `twoFactorEnabled = false`, revokes all **other** active sessions, and enqueues a security notice email.',
  })
  @ApiWrappedNullResponse({
    status: HttpStatus.OK,
    description: 'TOTP 2FA disabled (`data: null`) and other sessions revoked.',
    messageExample: 'Two-factor authentication disabled successfully.',
    pathExample: '/api/v1/users/me/2fa/disable',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Missing/both `code` and `recoveryCode` (`VALIDATION_FAILED`), or invalid TOTP/recovery code (`OTP_INVALID`).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/users/me/2fa/disable',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Invalid Bearer token or incorrect `password` (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/2fa/disable',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me/2fa/disable',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description: 'TOTP 2FA is not currently enabled (`TWO_FACTOR_NOT_ENABLED`).',
    errorCode: ErrorCode.TWO_FACTOR_NOT_ENABLED,
    messageExample: 'Two-factor authentication is not enabled.',
    pathExample: '/api/v1/users/me/2fa/disable',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'TOTP/recovery lockout (`Retry-After` set) or sensitive rate limit exceeded.',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me/2fa/disable',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/2fa/disable',
  })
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
  @ApiOperation({
    summary: 'Get remaining unused 2FA recovery code count',
    description:
      'Returns `{ remainingCount }` (`0`–`10`) representing how many unused recovery codes remain for the authenticated user (`0` when 2FA is disabled or all codes have been consumed).',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Remaining recovery codes count retrieved.',
    model: RecoveryCodesStatusResponseDto,
    messageExample: 'Recovery codes status retrieved successfully.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/status',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/status',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'User rate limit exceeded (`authUserIp` / `authUserIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/status',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/status',
  })
  getRecoveryCodesStatus(@CurrentUser() user: AuthenticatedUser) {
    return this.userSecurity.getRecoveryCodesStatus(user.userId);
  }

  @Post('me/2fa/recovery-codes/regenerate')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.recoveryCodesRegenerated')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Regenerate all 10 single-use 2FA recovery codes',
    description:
      'Requires `password` and a live 6-digit TOTP `code` (recovery codes are not accepted here). Atomically invalidates all previously issued recovery codes and returns 10 newly generated codes.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Previous recovery codes invalidated and 10 new codes issued.',
    model: RecoveryCodesResponseDto,
    messageExample: 'Recovery codes regenerated successfully.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/regenerate',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Malformed request or invalid/replayed 6-digit TOTP `code` (`OTP_INVALID`).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'The verification code is invalid.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/regenerate',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Invalid Bearer token or incorrect `password` (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/regenerate',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/regenerate',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description: 'TOTP 2FA is not enabled on this account (`TWO_FACTOR_NOT_ENABLED`).',
    errorCode: ErrorCode.TWO_FACTOR_NOT_ENABLED,
    messageExample: 'Two-factor authentication is not enabled.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/regenerate',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'TOTP verification lockout (`Retry-After` set) or sensitive rate limit exceeded.',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/regenerate',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/2fa/recovery-codes/regenerate',
  })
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
  @ApiOperation({
    summary: 'List OAuth accounts linked to the authenticated user',
    description:
      'Returns the list of OAuth 2.0 / OIDC providers (`provider`, `providerEmail`, `linkedAt`, `lastLoginAt`) currently linked to the caller’s account.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Linked OAuth accounts retrieved.',
    model: LinkedOAuthAccountsResponseDto,
    messageExample: 'Linked accounts retrieved successfully.',
    pathExample: '/api/v1/users/me/oauth',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/oauth',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'User rate limit exceeded (`authUserIp` / `authUserIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me/oauth',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/oauth',
  })
  getLinkedAccounts(@CurrentUser() user: AuthenticatedUser) {
    return this.userSecurity.listLinkedAccounts(user.userId);
  }

  @Post('me/oauth/:provider/link/start')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.users.oauthLinkInitiated')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  @ApiOriginCsrfHeader(true)
  @ApiOperation({
    summary: 'Initiate linking an OAuth 2.0 / OIDC provider to the current account',
    description:
      'Reauthenticates the user with `password` (and `code` XOR `recoveryCode` if `twoFactorEnabled` is `true`), sets the HttpOnly `oauth_tx` / `__Secure-oauth_tx` cookie in `link` mode, and returns `{ authorizationUrl, expiresAt }`. Navigate the browser to `authorizationUrl` to complete linking via `GET /api/v1/auth/oauth/:provider/callback`. Requires an allow-listed `Origin` header (`CookieCsrfGuard`).',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description:
      'OAuth link transaction created, `oauth_tx` cookie set, and `authorizationUrl` returned.',
    model: OAuthLinkStartResponseDto,
    messageExample: 'OAuth account linking initiated successfully.',
    pathExample: '/api/v1/users/me/oauth/google/link/start',
    headers: {
      'Set-Cookie': {
        description:
          'HttpOnly `oauth_tx` / `__Secure-oauth_tx` browser-binding cookie (`Path=/api/v1/auth/oauth`).',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Unsupported `:provider`, invalid body, missing/both 2FA step-up fields (`VALIDATION_FAILED`), or invalid 2FA code (`OTP_INVALID`).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/users/me/oauth/google/link/start',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Invalid Bearer token or wrong/missing local `password` (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/oauth/google/link/start',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Missing or disallowed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me/oauth/google/link/start',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Requested OAuth provider is not configured on this server.',
    errorCode: ErrorCode.RESOURCE_NOT_FOUND,
    messageExample: 'The requested resource was not found.',
    pathExample: '/api/v1/users/me/oauth/google/link/start',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description:
      'This OAuth provider is already linked to the user’s account (`AUTH_OAUTH_ALREADY_LINKED`).',
    errorCode: ErrorCode.AUTH_OAUTH_ALREADY_LINKED,
    messageExample: 'This OAuth provider is already linked to your account.',
    pathExample: '/api/v1/users/me/oauth/google/link/start',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      '2FA lockout (`Retry-After` set) or sensitive rate limit exceeded.',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me/oauth/google/link/start',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store or OIDC discovery is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/oauth/google/link/start',
  })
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
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Unlink an OAuth 2.0 / OIDC provider from the current account',
    description:
      'Reauthenticates the user with `password` (and `code` XOR `recoveryCode` if `twoFactorEnabled` is `true`), unlinks the specified `:provider`, revokes all **other** active sessions, and enqueues a security notice email. Fails with `409 Conflict` (`AUTH_OAUTH_LAST_AUTH_METHOD`) if the user has no local password and this is their last linked OAuth provider.',
  })
  @ApiWrappedNullResponse({
    status: HttpStatus.OK,
    description:
      'OAuth provider unlinked (`data: null`) and all other sessions revoked.',
    messageExample: 'OAuth account unlinked successfully.',
    pathExample: '/api/v1/users/me/oauth/google',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Unsupported `:provider`, invalid body, missing/both 2FA step-up fields (`VALIDATION_FAILED`), or invalid 2FA code (`OTP_INVALID`).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/users/me/oauth/google',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Invalid Bearer token or wrong `password` (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/users/me/oauth/google',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/users/me/oauth/google',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Specified OAuth provider is not linked to this account.',
    errorCode: ErrorCode.RESOURCE_NOT_FOUND,
    messageExample: 'The requested resource was not found.',
    pathExample: '/api/v1/users/me/oauth/google',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description:
      'Cannot unlink the user’s last remaining sign-in method (`AUTH_OAUTH_LAST_AUTH_METHOD`).',
    errorCode: ErrorCode.AUTH_OAUTH_LAST_AUTH_METHOD,
    messageExample: 'You cannot unlink your last remaining sign-in method.',
    pathExample: '/api/v1/users/me/oauth/google',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      '2FA lockout (`Retry-After` set) or sensitive rate limit exceeded.',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/users/me/oauth/google',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/users/me/oauth/google',
  })
  unlinkAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Param() params: OAuthProviderParamDto,
    @Body() dto: OAuthReauthenticateDto,
  ) {
    return this.userSecurity.unlinkOAuthAccount(user, params.provider, dto);
  }
}
