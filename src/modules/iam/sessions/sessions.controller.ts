import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { RevokeSessionsQueryDto } from './dtos/revoke-sessions-query.dto.js';
import { SessionResponseDto } from './dtos/session-response.dto.js';
import { SessionsService } from './sessions.service.js';
import { CurrentUser } from '@common/decorators/current-user.decorator.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import {
  ApiOriginCsrfHeader,
  ApiStandardErrorResponse,
  ApiWrappedResponse,
  REQUEST_ID_RESPONSE_HEADER,
} from '@common/swagger/api-envelope.decorator.js';
import {
  SWAGGER_BEARER_AUTH,
  SWAGGER_TAGS,
} from '@common/swagger/swagger.constants.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { SessionRevokeReason } from './enums/session-revoke-reason.enum.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import type { FastifyReply } from 'fastify';
import { AuthThrottle } from '@common/decorators/auth-throttle.decorator.js';
import { ResponseMessage } from '@common/decorators/response-message.decorator.js';

@ApiTags(SWAGGER_TAGS.SESSIONS)
@ApiBearerAuth(SWAGGER_BEARER_AUTH)
@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly sessionsService: SessionsService,
    private readonly cookieService: CookieService,
  ) {}

  @Get()
  @ResponseMessage('response.sessions.listRetrieved')
  @AuthThrottle('authSessionsIp')
  @ApiOperation({
    summary: 'List active sessions for the authenticated user',
    description:
      'Returns all non-revoked, unexpired sessions belonging to the authenticated user ordered by `createdAt DESC` (up to `MAX_ACTIVE_SESSIONS`, default `10`). Each item marks `isCurrent: true` on the caller’s active session, masks the last octet/hextet of `ipAddress`, and parses `User-Agent` into `deviceInfo`.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Active user sessions retrieved successfully.',
    model: SessionResponseDto,
    isArray: true,
    messageExample: 'Sessions retrieved successfully.',
    pathExample: '/api/v1/sessions',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [ErrorCode.AUTH_TOKEN_INVALID, ErrorCode.AUTH_TOKEN_EXPIRED],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/sessions',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'Session endpoint rate limit exceeded (`authSessionsIp`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/sessions',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/sessions',
  })
  listSessions(@CurrentUser() user: AuthenticatedUser) {
  return this.sessionsService.listActiveForUser(user.userId, user.sessionId);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthThrottle('authSessionsIp')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Revoke all sessions (or all other sessions) for the authenticated user',
    description:
      'Revokes active sessions in PostgreSQL and writes revocation tombstones to Redis so issued access tokens are invalidated immediately. Pass `?except_current=true` to keep the current session active; omit or pass `false` to revoke every session including the current one and clear the HttpOnly refresh cookie.',
  })
  @ApiNoContentResponse({
    description:
      'Target sessions revoked (empty response body; `Set-Cookie` clears refresh token cookie when `except_current` is not `true`).',
    headers: REQUEST_ID_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Query parameter `except_current` is not a valid boolean (`true`/`false`).',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/sessions',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [ErrorCode.AUTH_TOKEN_INVALID, ErrorCode.AUTH_TOKEN_EXPIRED],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/sessions',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/sessions',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'Session endpoint rate limit exceeded (`authSessionsIp`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/sessions',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/sessions',
  })
  async revokeAllSessions(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: RevokeSessionsQueryDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.sessionsService.revokeAllForUser(
      user.userId,
      query.except_current ? user.sessionId : undefined,
      user.userId,
    );
    if (!query.except_current) {
      this.cookieService.clearRefreshToken(reply);
    }
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthThrottle('authSessionsIp')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Revoke a specific session by ID',
    description:
      'Idempotently revokes the specified session if it belongs to the authenticated user. Returns `204 No Content` even if the session ID is already revoked, unknown, or owned by another user (preventing cross-account session UUID enumeration). Clears the refresh token cookie if `:id` matches the caller’s current `sessionId`.',
  })
  @ApiParam({
    name: 'id',
    description: 'UUIDv4 of the user session to revoke.',
    type: String,
    format: 'uuid',
    example: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  })
  @ApiNoContentResponse({
    description:
      'Session revoked (or no-op if already revoked / not owned by caller). Clears refresh cookie when revoking the current session.',
    headers: REQUEST_ID_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Path parameter `id` is not a valid UUID.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/sessions/not-a-uuid',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [ErrorCode.AUTH_TOKEN_INVALID, ErrorCode.AUTH_TOKEN_EXPIRED],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/sessions/7c9e6679-7425-40de-944b-e07fc1f90ae7',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'An auth cookie accompanied the request without an allow-listed `Origin` header (`CookieCsrfGuard`).',
    errorCode: ErrorCode.AUTH_ORIGIN_REQUIRED,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/sessions/7c9e6679-7425-40de-944b-e07fc1f90ae7',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'Session endpoint rate limit exceeded (`authSessionsIp`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/sessions/7c9e6679-7425-40de-944b-e07fc1f90ae7',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/sessions/7c9e6679-7425-40de-944b-e07fc1f90ae7',
  })
  async revokeSession(
    @Param('id', new ParseUUIDPipe()) sessionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    const revoked = await this.sessionsService.revokeSessionForUser(
      sessionId,
      user.userId,
      SessionRevokeReason.LOGOUT,
    );
    if (revoked && sessionId === user.sessionId) {
      this.cookieService.clearRefreshToken(reply);
    }
  }
}
