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
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AgentInfo } from '@common/decorators/agent-info.decorator.js';
import { Geo } from '@common/decorators/geo.decorator.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import {
  ApiOriginCsrfHeader,
  ApiStandardErrorResponse,
  ApiWrappedNullResponse,
  ApiWrappedResponse,
  ApiWrappedUnionResponse,
  REQUEST_ID_RESPONSE_HEADER,
  RETRY_AFTER_RESPONSE_HEADER,
} from '@common/swagger/api-envelope.decorator.js';
import { AcceptedOperationResponseDto } from '@common/swagger/swagger-response.dto.js';
import {
  SWAGGER_BEARER_AUTH,
  SWAGGER_OAUTH_HANDOFF_COOKIE_AUTH,
  SWAGGER_OAUTH_TX_COOKIE_AUTH,
  SWAGGER_REFRESH_COOKIE_AUTH,
  SWAGGER_SIGNUP_COOKIE_AUTH,
  SWAGGER_TAGS,
} from '@common/swagger/swagger.constants.js';
import type { IDeviceInfo } from '@common/types/device.model.js';
import type { IGeoInfo } from '@common/types/geo.model.js';
import {
  ResponseMessage,
  SkipResponseWrap,
} from '@common/decorators/response-message.decorator.js';
import { OAuthExchangeDto } from '@modules/iam/oauth/dtos/oauth-exchange.dto.js';
import { OAuthProviderParamDto } from '@modules/iam/oauth/dtos/oauth-provider-param.dto.js';
import {
  LoginChallengeResponseDto,
  OtpDispatchResponseDto,
  PasswordChangedResponseDto,
  PasswordResetTokenValidResponseDto,
  SessionTokenResponseDto,
} from './dtos/auth-response.dto.js';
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
import { RequireCaptcha } from '@common/decorators/require-captcha.decorator.js';
import { CaptchaGuard } from '@infrastructure/captcha/captcha.guard.js';

@ApiTags(SWAGGER_TAGS.AUTH)
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @UseGuards(CaptchaGuard)
  @RequireCaptcha()
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.login')
  @AuthThrottle('authLoginIp', 'authLoginIdentifier')
  @ApiOriginCsrfHeader(true)
  @ApiOperation({
    summary: 'Authenticate with email and password',
    description:
      'Verifies email and Argon2id password credentials using constant-time dummy verification for unknown or locked identifiers. Requires an allow-listed `Origin` header (`CookieCsrfGuard`). When `TURNSTILE_SECRET_KEY` is configured, a valid `cf-turnstile-response` is also required.\n\n- **2FA disabled**: Issues a session, sets the HttpOnly refresh token cookie (`__Secure-iam_rt` / `iam_rt`), evicts oldest sessions beyond `MAX_ACTIVE_SESSIONS`, and returns `SessionTokenResponseDto`.\n- **2FA enabled**: Returns `LoginChallengeResponseDto` (`{ requiresVerification: true, challengeId, expiresAt }`) without setting a session cookie; follow up with `POST /api/v1/auth/login/verify` or `POST /api/v1/auth/login/recovery`.',
  })
  @ApiWrappedUnionResponse({
    status: HttpStatus.OK,
    description:
      'Authenticated session tokens (`SessionTokenResponseDto` + `Set-Cookie` refresh token) OR pending 2FA challenge (`LoginChallengeResponseDto`).',
    models: [SessionTokenResponseDto, LoginChallengeResponseDto],
    messageExample: 'Login completed successfully.',
    pathExample: '/api/v1/auth/login',
    headers: {
      'Set-Cookie': {
        description:
          'HttpOnly refresh token cookie (`__Secure-iam_rt` or `iam_rt`). Present only when `twoFactorEnabled` is `false`.',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Invalid email or password format.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/login',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Invalid credentials, unverified/inactive account, temporary login lockout, or session activation failure.',
    errorCode: [
      ErrorCode.AUTH_INVALID_CREDENTIALS,
      ErrorCode.AUTH_SESSION_ACTIVATION_FAILED,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/auth/login',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'Missing or disallowed `Origin` header, or missing/invalid Turnstile response when CAPTCHA is enabled.',
    errorCode: [ErrorCode.AUTH_ORIGIN_REQUIRED, ErrorCode.AUTHZ_FORBIDDEN],
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/login',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'IP or identifier login rate limit exceeded (`authLoginIp` / `authLoginIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/login',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store or Argon2 concurrency queue unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/login',
  })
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
  @ApiOriginCsrfHeader(true)
  @ApiOperation({
    summary: 'Complete 2FA login challenge with a 6-digit TOTP code',
    description:
      'Redeems a single-use `challengeId` (bound to the caller `User-Agent`) together with a 6-digit authenticator TOTP code. Enforces monotonic TOTP time-step replay protection, issues the session, sets the HttpOnly refresh cookie, and returns `SessionTokenResponseDto`. Requires an allow-listed `Origin` header.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'TOTP verified; access token issued and refresh cookie set.',
    model: SessionTokenResponseDto,
    messageExample: 'Login verification completed successfully.',
    pathExample: '/api/v1/auth/login/verify',
    headers: {
      'Set-Cookie': {
        description: 'HttpOnly refresh token cookie (`__Secure-iam_rt` or `iam_rt`).',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Malformed payload or invalid/replayed 6-digit TOTP code (`OTP_INVALID`).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'The verification code is invalid.',
    pathExample: '/api/v1/auth/login/verify',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Challenge expired, unknown, already claimed, `User-Agent` mismatch (`AUTH_CODE_INVALID`), or account no longer eligible (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_CODE_INVALID,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
      ErrorCode.AUTH_SESSION_ACTIVATION_FAILED,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/auth/login/verify',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Missing or disallowed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/login/verify',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'TOTP verification locked out (`TOTP_LOCK_SECONDS`, includes `Retry-After` header) or IP/challenge throttle exceeded.',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample:
      'Too many incorrect verification attempts. Try again in 900 seconds.',
    pathExample: '/api/v1/auth/login/verify',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/login/verify',
  })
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
  @ApiOriginCsrfHeader(true)
  @ApiOperation({
    summary: 'Complete 2FA login challenge with a single-use recovery code',
    description:
      'Redeems a pending `challengeId` using one of the user’s unused 16-character Crockford Base32 recovery codes. Marks the recovery code consumed, enqueues a security alert email reporting remaining unused codes, sets the HttpOnly refresh cookie, and returns `SessionTokenResponseDto`. Requires an allow-listed `Origin` header.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Recovery code consumed; access token issued and refresh cookie set.',
    model: SessionTokenResponseDto,
    messageExample: 'Login verification completed successfully.',
    pathExample: '/api/v1/auth/login/recovery',
    headers: {
      'Set-Cookie': {
        description: 'HttpOnly refresh token cookie (`__Secure-iam_rt` or `iam_rt`).',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Malformed payload or invalid/already-used recovery code (`OTP_INVALID`).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'The verification code is invalid.',
    pathExample: '/api/v1/auth/login/recovery',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Challenge expired, unknown, `User-Agent` mismatch (`AUTH_CODE_INVALID`), or account ineligible (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_CODE_INVALID,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
      ErrorCode.AUTH_SESSION_ACTIVATION_FAILED,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/auth/login/recovery',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Missing or disallowed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/login/recovery',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'Recovery-code attempts locked out (`RECOVERY_CODE_LOCK_SECONDS`, includes `Retry-After` header) or IP/challenge throttle exceeded.',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample:
      'Too many incorrect verification attempts. Try again in 900 seconds.',
    pathExample: '/api/v1/auth/login/recovery',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/login/recovery',
  })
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
  @ApiCookieAuth(SWAGGER_REFRESH_COOKIE_AUTH)
  @ApiOriginCsrfHeader(true)
  @ApiOperation({
    summary: 'Rotate refresh token cookie and issue a new access token',
    description:
      'Reads the HttpOnly refresh cookie (`__Secure-iam_rt` / `iam_rt`), rotates the secret hash atomically in PostgreSQL, updates the active `jti` in Redis, sets the rotated refresh cookie, and returns a fresh `SessionTokenResponseDto`. Requires an allow-listed `Origin` header.\n\n- Presenting the immediately preceding token within `REUSE_GRACE_SECONDS` (default `20s`) returns `409 Conflict` (`AUTH_REFRESH_RACE`) without revoking the session.\n- Presenting a rotated token after the grace window revokes the entire session and returns `401 Unauthorized` (`AUTH_REFRESH_REUSED`).',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Refresh token rotated and new access token issued.',
    model: SessionTokenResponseDto,
    messageExample: 'Tokens refreshed successfully.',
    pathExample: '/api/v1/auth/refresh',
    headers: {
      'Set-Cookie': {
        description: 'Rotated HttpOnly refresh token cookie.',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Missing, malformed, expired, or revoked refresh cookie (`AUTH_REFRESH_INVALID`), or replay of a previously rotated token outside the grace window (`AUTH_REFRESH_REUSED`).',
    errorCode: [ErrorCode.AUTH_REFRESH_INVALID, ErrorCode.AUTH_REFRESH_REUSED],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/auth/refresh',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Missing or disallowed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/refresh',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description:
      'Concurrent refresh race detected within `REUSE_GRACE_SECONDS` (`AUTH_REFRESH_RACE`). Safe for client to retry with the latest cookie.',
    errorCode: ErrorCode.AUTH_REFRESH_RACE,
    messageExample: 'The request conflicts with the current resource state.',
    pathExample: '/api/v1/auth/refresh',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'Refresh IP rate limit exceeded (`authRefreshIp`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/refresh',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session activation failed (database rotation compensated).',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/refresh',
  })
  refresh(@Res({ passthrough: true }) reply: FastifyReply) {
    return this.authService.refresh(reply);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthThrottle('authSessionsIp')
  @ApiBearerAuth(SWAGGER_BEARER_AUTH)
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Log out and revoke the current session',
    description:
      'Requires a valid Bearer access token. Marks the caller’s current session revoked in PostgreSQL, writes a revocation tombstone to Redis (invalidating the current `jti` immediately), and clears the HttpOnly refresh cookie.',
  })
  @ApiNoContentResponse({
    description: 'Session revoked and refresh cookie cleared (empty body).',
    headers: {
      ...REQUEST_ID_RESPONSE_HEADER,
      'Set-Cookie': {
        description: 'Clears the HttpOnly refresh token cookie.',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or already-revoked Bearer access token.',
    errorCode: [ErrorCode.AUTH_TOKEN_INVALID, ErrorCode.AUTH_TOKEN_EXPIRED],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/auth/logout',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/logout',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'Session rate limit exceeded (`authSessionsIp`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/logout',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/logout',
  })
  logout(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.authService.logout(user.sessionId, reply);
  }

  @Post('signup/start')
  @UseGuards(CaptchaGuard)
  @RequireCaptcha()
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('response.auth.signupStarted')
  @AuthThrottle('authSignupIp', 'authSignupIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Start email signup and send a 6-digit verification OTP',
    description:
      'Enumeration-safe signup initiation with a `200ms` minimum response time floor. Sends a 6-digit OTP to unregistered emails (`OTP_EXPIRATION_TIME`, default `300s`), sends an "account already exists" notice to registered emails, and suppresses internal OTP cooldown errors so both cases return identical `{ status: "sent", cooldownMs: 0 }`. When `TURNSTILE_SECRET_KEY` is configured, a valid `cf-turnstile-response` is required.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.ACCEPTED,
    description: 'Signup verification dispatch accepted.',
    model: OtpDispatchResponseDto,
    messageExample: 'Signup verification code sent.',
    pathExample: '/api/v1/auth/signup/start',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Invalid email address.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/signup/start',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'Missing or disallowed `Origin` header, or missing/invalid Turnstile response when CAPTCHA is enabled.',
    errorCode: [ErrorCode.AUTH_ORIGIN_REQUIRED, ErrorCode.AUTHZ_FORBIDDEN],
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/signup/start',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'Signup IP or identifier rate limit exceeded (`authSignupIp` / `authSignupIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/signup/start',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis OTP store or BullMQ mail queue is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/signup/start',
  })
  startSignup(@Body() { email }: SignupStartDto) {
    return this.authService.signupStart(email);
  }

  @Post('signup/verify')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.signupVerified')
  @AuthThrottle('authOtpVerifyIp', 'authOtpVerifyIdentifier')
  @ApiOriginCsrfHeader(true)
  @ApiOperation({
    summary: 'Verify signup email OTP and issue signup token cookie',
    description:
      'Verifies the 6-digit signup OTP for `email`. On success, sets the HttpOnly `__Host-signup_token` cookie (`Secure; SameSite=Strict; Path=/; Max-Age=900`, bound to SHA-256 of caller `User-Agent`) required by `POST /api/v1/auth/signup/complete`. Requires an allow-listed `Origin` header.',
  })
  @ApiWrappedNullResponse({
    status: HttpStatus.OK,
    description:
      'Signup email verified (`data: null`) and `__Host-signup_token` cookie set.',
    messageExample: 'Signup verification completed successfully.',
    pathExample: '/api/v1/auth/signup/verify',
    headers: {
      'Set-Cookie': {
        description:
          'HttpOnly `__Host-signup_token` cookie (`Secure; SameSite=Strict; Max-Age=900`).',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Invalid request fields (`VALIDATION_FAILED`) or invalid/expired/locked signup OTP (`OTP_INVALID` — normalized to prevent enumeration).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'The verification code is invalid.',
    pathExample: '/api/v1/auth/signup/verify',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Missing or disallowed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/signup/verify',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'OTP verification IP or identifier throttle exceeded (`authOtpVerifyIp` / `authOtpVerifyIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/signup/verify',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis OTP/token store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/signup/verify',
  })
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
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Resend signup verification OTP',
    description:
      'Enumeration-safe resend endpoint with identical semantics and `200ms` timing floor as `POST /api/v1/auth/signup/start`.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.ACCEPTED,
    description: 'Signup OTP resend accepted.',
    model: OtpDispatchResponseDto,
    messageExample: 'Signup verification code resent.',
    pathExample: '/api/v1/auth/signup/resend',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Invalid email address.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/signup/resend',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/signup/resend',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'Signup IP or identifier rate limit exceeded (`authSignupIp` / `authSignupIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/signup/resend',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis OTP store or BullMQ mail queue is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/signup/resend',
  })
  resendSignup(@Body() { email }: ResendSignupDto) {
    return this.authService.signupResend(email);
  }

  @Post('signup/complete')
  @Public()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('response.auth.signupCompleted')
  @AuthThrottle('authOtpIp', 'authOtpIdentifier')
  @ApiCookieAuth(SWAGGER_SIGNUP_COOKIE_AUTH)
  @ApiOriginCsrfHeader(true)
  @ApiOperation({
    summary: 'Complete account registration using the verified signup cookie',
    description:
      'Consumes the single-use `__Host-signup_token` cookie (requiring matching `User-Agent` and allow-listed `Origin` header), creates the verified user record, hashes `password` with Argon2id, issues an authenticated session, sets the HttpOnly refresh cookie, clears `__Host-signup_token`, and returns `SessionTokenResponseDto`.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.CREATED,
    description:
      'Account created, session issued, refresh cookie set, and `__Host-signup_token` cleared.',
    model: SessionTokenResponseDto,
    messageExample: 'Signup completed successfully.',
    pathExample: '/api/v1/auth/signup/complete',
    headers: {
      'Set-Cookie': {
        description:
          'Sets the HttpOnly refresh token cookie and clears `__Host-signup_token`.',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Weak password, invalid `displayName`, or unsupported `locale`.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/signup/complete',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Missing, expired, concurrently claimed, or `User-Agent`-mismatched `__Host-signup_token` cookie (`AUTH_TOKEN_INVALID`), or session activation failure.',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_SESSION_ACTIVATION_FAILED,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/auth/signup/complete',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Missing or disallowed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/signup/complete',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description: 'Email address was registered concurrently (`AUTH_EMAIL_ALREADY_EXISTS`).',
    errorCode: ErrorCode.AUTH_EMAIL_ALREADY_EXISTS,
    messageExample: 'The request conflicts with the current resource state.',
    pathExample: '/api/v1/auth/signup/complete',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'OTP IP or identifier rate limit exceeded (`authOtpIp` / `authOtpIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/signup/complete',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/signup/complete',
  })
  completeSignup(
    @Body() dto: CompleteSignupDto,
    @AgentInfo() agentInfo: IDeviceInfo,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.authService.signupComplete(dto, agentInfo, reply);
  }

  @Post('password-reset/request')
  @UseGuards(CaptchaGuard)
  @RequireCaptcha()
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('response.auth.passwordResetRequested')
  @AuthThrottle('authPasswordResetIp', 'authPasswordResetIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Request a password reset email link',
    description:
      'Enumeration-safe password reset initiation (`200ms` minimum response floor). Invalidates previous unused reset tokens for the user, persists a new pepper-hashed reset token (`PASSWORD_RESET_TTL_SECONDS`, default `3600s`), and enqueues an email containing `${APP_URL}/reset-password?token=<locator>.<secret>` when an active verified user exists (including OAuth-only accounts setting an initial password). When `TURNSTILE_SECRET_KEY` is configured, a valid `cf-turnstile-response` is required.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.ACCEPTED,
    description: 'Password reset request accepted.',
    model: AcceptedOperationResponseDto,
    messageExample: 'Password reset instructions requested successfully.',
    pathExample: '/api/v1/auth/password-reset/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Invalid email address.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/password-reset/request',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'Missing or disallowed `Origin` header, or missing/invalid Turnstile response when CAPTCHA is enabled.',
    errorCode: [ErrorCode.AUTH_ORIGIN_REQUIRED, ErrorCode.AUTHZ_FORBIDDEN],
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/password-reset/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'Password reset rate limit exceeded (`authPasswordResetIp` / `authPasswordResetIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/password-reset/request',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Mail queue or backing store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/password-reset/request',
  })
  requestPasswordReset(@Body() { email }: RequestPasswordResetDto) {
    return this.authService.requestPasswordReset(email);
  }

  @Post('password-reset/validate')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.passwordResetValidated')
  @AuthThrottle('authPasswordResetIp', 'authResetTokenIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Validate a password reset token without consuming it',
    description:
      'Checks that a `<locator>.<secret>` password reset token is structurally valid, unused, and unexpired so frontend reset forms can pre-validate links before prompting for a new password.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Password reset token is valid and active.',
    model: PasswordResetTokenValidResponseDto,
    messageExample: 'Password reset token validated successfully.',
    pathExample: '/api/v1/auth/password-reset/validate',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Missing or over-length `token` field.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/password-reset/validate',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Reset token is malformed, unknown, expired, or already used.',
    errorCode: ErrorCode.AUTH_RESET_TOKEN_INVALID,
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/auth/password-reset/validate',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/password-reset/validate',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'Reset validation rate limit exceeded (`authPasswordResetIp` / `authResetTokenIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/password-reset/validate',
  })
  validatePasswordReset(@Body() dto: ValidatePasswordResetDto) {
    return this.authService.validatePasswordReset(dto);
  }

  @Post('password-reset/confirm')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.passwordChanged')
  @AuthThrottle('authPasswordResetIp', 'authResetTokenIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Confirm password reset and revoke all active sessions',
    description:
      'Atomically consumes the reset token, creates or updates the user’s Argon2id password credential, and revokes **all** active sessions in PostgreSQL and Redis.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Password reset completed and all sessions revoked.',
    model: PasswordChangedResponseDto,
    messageExample: 'Password changed successfully.',
    pathExample: '/api/v1/auth/password-reset/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Weak `newPassword`, `confirmPassword` mismatch, or invalid `token` field.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/password-reset/confirm',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Reset token is malformed, expired, already consumed, or the owning user is inactive.',
    errorCode: ErrorCode.AUTH_RESET_TOKEN_INVALID,
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/auth/password-reset/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/password-reset/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'Reset confirmation rate limit exceeded (`authPasswordResetIp` / `authResetTokenIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/password-reset/confirm',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis revocation store or Argon2 queue is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/password-reset/confirm',
  })
  confirmPasswordReset(@Body() dto: ConfirmPasswordResetDto) {
    return this.authService.confirmPasswordReset(dto);
  }

  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('response.auth.passwordChanged')
  @AuthThrottle('authPasswordChangeIp', 'authSensitiveIdentifier')
  @ApiBearerAuth(SWAGGER_BEARER_AUTH)
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Change password for the authenticated user',
    description:
      'Verifies `currentPassword` (plus TOTP `code` XOR `recoveryCode` step-up when `twoFactorEnabled` is `true`), updates the Argon2id password hash, and revokes all **other** sessions while preserving the caller’s current session.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Password updated and all other sessions revoked.',
    model: PasswordChangedResponseDto,
    messageExample: 'Password changed successfully.',
    pathExample: '/api/v1/auth/change-password',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'Weak `newPassword`, `confirmPassword` mismatch, missing/both 2FA step-up fields (`VALIDATION_FAILED`), or invalid 2FA code (`OTP_INVALID`).',
    errorCode: [ErrorCode.VALIDATION_FAILED, ErrorCode.OTP_INVALID],
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/change-password',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Missing/expired Bearer token (`AUTH_TOKEN_INVALID`) or wrong `currentPassword` (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_TOKEN_INVALID,
      ErrorCode.AUTH_TOKEN_EXPIRED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
    ],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/auth/change-password',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/change-password',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'Password-change throttle or 2FA step-up lockout exceeded (`Retry-After` set on 2FA lockout).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/change-password',
    headers: RETRY_AFTER_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/change-password',
  })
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
  @ApiOperation({
    summary: 'Initiate browser OAuth 2.0 / OIDC login redirect',
    description:
      'Top-level browser navigation endpoint (`@SkipResponseWrap()`). Generates PKCE (`S256`), `state`, and `nonce`, stores transaction state in Redis (`OAUTH_STATE_TTL_SECONDS`, default `300s`), sets the HttpOnly `oauth_tx` / `__Secure-oauth_tx` cookie (`Path=/api/v1/auth/oauth`), and responds with `302 Found` to the provider’s authorization URL. If the provider is unconfigured or discovery fails, redirects `302` to `${OAUTH_FRONTEND_REDIRECT_URL}#error=provider_unavailable|failed`.',
  })
  @ApiResponse({
    status: HttpStatus.FOUND,
    description:
      'Redirects the browser to the OAuth provider authorization screen (or frontend `#error=...` fragment on configuration/discovery failure).',
    headers: {
      ...REQUEST_ID_RESPONSE_HEADER,
      Location: {
        description: 'OAuth provider authorization URL or frontend `#error=...` redirect URL.',
        schema: {
          type: 'string',
          format: 'uri',
          example: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=...',
        },
      },
      'Set-Cookie': {
        description:
          'HttpOnly `oauth_tx` / `__Secure-oauth_tx` browser-binding cookie (`SameSite=Lax; Path=/api/v1/auth/oauth`).',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Unsupported `:provider` path parameter (`OAuthProvider`).',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/oauth/unsupported/authorize',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'OAuth IP rate limit exceeded (`authOAuthIp`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/oauth/google/authorize',
  })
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
  @ApiCookieAuth(SWAGGER_OAUTH_TX_COOKIE_AUTH)
  @ApiOperation({
    summary: 'Handle OAuth 2.0 / OIDC provider callback redirect',
    description:
      'Browser callback endpoint (`@SkipResponseWrap()`) handling both `login` and authenticated `link` flows. Validates and clears the `oauth_tx` / `__Secure-oauth_tx` cookie, verifies OIDC `state`, PKCE `code_verifier`, and ID-token `nonce`.\n\n- **Login success**: Sets the HttpOnly `oauth_handoff` / `__Secure-oauth_handoff` cookie and redirects `302` to `${OAUTH_FRONTEND_REDIRECT_URL}#code=<singleUseHandoffCode>`.\n- **Link success**: Links the provider account and redirects `302` to `${OAUTH_FRONTEND_LINK_REDIRECT_URL}#status=linked`.\n- **Collision / denial / error**: Never auto-links existing password accounts; redirects `302` with `#error=access_denied|state_invalid|email_unverified|email_missing|account_link_required|account_unavailable|account_suspended|provider_unavailable|failed`.',
  })
  @ApiQuery({
    name: 'code',
    required: false,
    type: String,
    description: 'Authorization code issued by the OAuth 2.0 / OIDC provider on user consent.',
  })
  @ApiQuery({
    name: 'state',
    required: false,
    type: String,
    description: 'Opaque CSRF and transaction state parameter echoed back by the OAuth provider.',
  })
  @ApiQuery({
    name: 'error',
    required: false,
    type: String,
    description: 'OAuth error code returned by the provider (for example `access_denied`).',
  })
  @ApiQuery({
    name: 'error_description',
    required: false,
    type: String,
    description: 'Optional human-readable error description from the OAuth provider.',
  })
  @ApiResponse({
    status: HttpStatus.FOUND,
    description:
      'Redirects the browser to the configured frontend callback URL with `#code=...`, `#status=linked`, or `#error=...` fragment.',
    headers: {
      ...REQUEST_ID_RESPONSE_HEADER,
      Location: {
        description:
          'Frontend redirect URL carrying `#code=<handoffCode>`, `#status=linked`, or `#error=<reason>`.',
        schema: {
          type: 'string',
          format: 'uri',
          example: 'http://localhost:3001/auth/oauth/callback#code=ho_9a8b7c6d5e4f',
        },
      },
      'Set-Cookie': {
        description:
          'Clears `oauth_tx` / `__Secure-oauth_tx` and, on login success, sets `oauth_handoff` / `__Secure-oauth_handoff`.',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Unsupported `:provider` path parameter (`OAuthProvider`).',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/oauth/unsupported/callback',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'OAuth IP rate limit exceeded (`authOAuthIp`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/oauth/google/callback',
  })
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
  @ApiCookieAuth(SWAGGER_OAUTH_HANDOFF_COOKIE_AUTH)
  @ApiOriginCsrfHeader(true)
  @ApiOperation({
    summary: 'Exchange a single-use OAuth handoff code for session tokens or a 2FA challenge',
    description:
      'Consumes the single-use `code` from the `#code=...` URL fragment alongside the HttpOnly `oauth_handoff` / `__Secure-oauth_handoff` browser-binding cookie, matching `User-Agent`, and allow-listed `Origin` header (`OAUTH_HANDOFF_TTL_SECONDS`, default `60s`). Always clears the handoff cookie.\n\n- **2FA disabled**: Issues a session, sets the HttpOnly refresh cookie, and returns `SessionTokenResponseDto`.\n- **2FA enabled**: Returns `LoginChallengeResponseDto` (`{ requiresVerification: true, challengeId, expiresAt }`).',
  })
  @ApiWrappedUnionResponse({
    status: HttpStatus.OK,
    description:
      'Authenticated session tokens (`SessionTokenResponseDto` + refresh cookie) OR pending 2FA challenge (`LoginChallengeResponseDto`).',
    models: [SessionTokenResponseDto, LoginChallengeResponseDto],
    messageExample: 'Login completed successfully.',
    pathExample: '/api/v1/auth/oauth/exchange',
    headers: {
      'Set-Cookie': {
        description:
          'Clears `oauth_handoff` / `__Secure-oauth_handoff` and, when 2FA is disabled, sets the HttpOnly refresh cookie.',
        schema: { type: 'string' },
      },
    },
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Missing or over-length handoff `code`.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/auth/oauth/exchange',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description:
      'Missing/expired/claimed handoff code or cookie/UA mismatch (`AUTH_OAUTH_STATE_INVALID`), suspended account (`AUTH_ACCOUNT_SUSPENDED`), or unavailable account (`AUTH_INVALID_CREDENTIALS`).',
    errorCode: [
      ErrorCode.AUTH_OAUTH_STATE_INVALID,
      ErrorCode.AUTH_ACCOUNT_SUSPENDED,
      ErrorCode.AUTH_INVALID_CREDENTIALS,
      ErrorCode.AUTH_SESSION_ACTIVATION_FAILED,
    ],
    messageExample:
      'The OAuth session is invalid or has expired. Please try signing in again.',
    pathExample: '/api/v1/auth/oauth/exchange',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Missing or disallowed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/auth/oauth/exchange',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Google OIDC integration is not configured on this server.',
    errorCode: ErrorCode.RESOURCE_NOT_FOUND,
    messageExample: 'The requested resource was not found.',
    pathExample: '/api/v1/auth/oauth/exchange',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'OAuth IP rate limit exceeded (`authOAuthIp`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/auth/oauth/exchange',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/auth/oauth/exchange',
  })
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
