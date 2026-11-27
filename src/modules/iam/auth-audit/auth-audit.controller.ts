import {
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import {
  ApiNoContentResponse,
  ApiOperation,
  ApiParam,
} from '@nestjs/swagger';
import { AdminController } from '@common/decorators/admin/admin-controller.decorator.js';
import { AuthThrottle } from '@common/decorators/auth-throttle.decorator.js';
import { CurrentUser } from '@common/decorators/current-user.decorator.js';
import { ResponseMessage } from '@common/decorators/response-message.decorator.js';
import { Roles } from '@common/decorators/roles.decorator.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import type { Paginated } from '@common/pagination/pagination.types.js';
import {
  ApiOriginCsrfHeader,
  ApiPaginatedResponse,
  ApiStandardErrorResponse,
  ApiWrappedResponse,
  REQUEST_ID_RESPONSE_HEADER,
} from '@common/swagger/api-envelope.decorator.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { AdminAuthAuditService } from './auth-audit.service.js';
import { AuthAuditRecordResponseDto } from './dtos/auth-audit-record-response.dto.js';
import { ListAuthAuditQueryDto } from './dtos/list-auth-audit-query.dto.js';

@AdminController('auth-audit')
export class AdminAuthAuditController {
  constructor(private readonly adminAuthAuditService: AdminAuthAuditService) {}

  @Get()
  @ResponseMessage('response.admin.authAudit.listRetrieved')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  @ApiOperation({
    summary: 'Retrieve paginated authentication audit log records',
    description:
      'Requires a valid Bearer access token with role `admin` or `super_admin`. Returns cursor-paginated immutable authentication audit log entries ordered by `createdAt DESC, id DESC` (bounded by PostgreSQL `statement_timeout = AUDIT_QUERY_TIMEOUT_MS`, default `5000ms`). Cryptographic `identifierHash` and `pepperVersion` columns are never exposed.',
  })
  @ApiPaginatedResponse(AuthAuditRecordResponseDto, {
    type: 'cursor',
    status: HttpStatus.OK,
    description: 'Paginated audit log records retrieved successfully.',
    messageExample: 'Authentication audit logs retrieved successfully.',
    pathExample: '/api/v1/admin/auth-audit',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Invalid cursor, limit, or filter query parameter.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/admin/auth-audit',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [ErrorCode.AUTH_TOKEN_INVALID, ErrorCode.AUTH_TOKEN_EXPIRED],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/admin/auth-audit',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Authenticated user does not hold `admin` or `super_admin` role.',
    errorCode: ErrorCode.AUTHZ_FORBIDDEN,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/admin/auth-audit',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'IP or user rate limit exceeded (`authUserIp` / `authUserIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/admin/auth-audit',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/admin/auth-audit',
  })
  findAll(
    @Query() query: ListAuthAuditQueryDto,
  ): Promise<Paginated<AuthAuditRecordResponseDto>> {
    return this.adminAuthAuditService.findAll(query);
  }

  @Get(':id')
  @ResponseMessage('response.admin.authAudit.retrieved')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  @ApiOperation({
    summary: 'Retrieve an authentication audit log record by ID',
    description:
      'Requires a valid Bearer access token with role `admin` or `super_admin`. Fetches a single authentication audit record by UUID.',
  })
  @ApiParam({
    name: 'id',
    description: 'UUIDv4 of the authentication audit log record.',
    type: String,
    format: 'uuid',
    example: '11111111-1111-4111-8111-111111111111',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Audit log record retrieved successfully.',
    model: AuthAuditRecordResponseDto,
    messageExample: 'Authentication audit log retrieved successfully.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Path parameter `id` is not a valid UUID.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/admin/auth-audit/not-a-uuid',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [ErrorCode.AUTH_TOKEN_INVALID, ErrorCode.AUTH_TOKEN_EXPIRED],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Authenticated user does not hold `admin` or `super_admin` role.',
    errorCode: ErrorCode.AUTHZ_FORBIDDEN,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'No authentication audit log record exists for the given `id`.',
    errorCode: ErrorCode.RESOURCE_NOT_FOUND,
    messageExample: 'The requested resource was not found.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'IP or user rate limit exceeded (`authUserIp` / `authUserIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  findById(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AuthAuditRecordResponseDto> {
    return this.adminAuthAuditService.findById(id);
  }

  @Delete(':id')
  @Roles([SystemRoleEnum.SUPER_ADMIN])
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Delete an authentication audit log record by ID (super_admin only)',
    description:
      'Restricted strictly to `super_admin` (`admin` and `user` roles receive `403 Forbidden`). Deletes the specified audit log record inside a transaction with `app.audit_allow_admin_delete = on` to satisfy the PostgreSQL immutability trigger, and emits a structured `admin.auth_audit_deleted` security log entry.',
  })
  @ApiParam({
    name: 'id',
    description: 'UUIDv4 of the authentication audit log record to delete.',
    type: String,
    format: 'uuid',
    example: '11111111-1111-4111-8111-111111111111',
  })
  @ApiNoContentResponse({
    description: 'Authentication audit log record deleted (empty response body).',
    headers: REQUEST_ID_RESPONSE_HEADER,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Path parameter `id` is not a valid UUID.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/admin/auth-audit/not-a-uuid',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [ErrorCode.AUTH_TOKEN_INVALID, ErrorCode.AUTH_TOKEN_EXPIRED],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description:
      'Caller is not `super_admin` (`AUTHZ_FORBIDDEN`), or an auth cookie accompanied the request without an allow-listed `Origin` header (`AUTH_ORIGIN_REQUIRED`).',
    errorCode: [ErrorCode.AUTHZ_FORBIDDEN, ErrorCode.AUTH_ORIGIN_REQUIRED],
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'No authentication audit log record exists for the given `id`.',
    errorCode: ErrorCode.RESOURCE_NOT_FOUND,
    messageExample: 'The requested resource was not found.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description:
      'Sensitive operation rate limit exceeded (`authSensitiveIp` / `authSensitiveIdentifier`).',
    errorCode: ErrorCode.RATE_LIMITED,
    messageExample: 'Too many requests. Please try again later.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Redis session-state store is temporarily unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/admin/auth-audit/11111111-1111-4111-8111-111111111111',
  })
  deleteById(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    return this.adminAuthAuditService.deleteById(id, user.userId);
  }
}
