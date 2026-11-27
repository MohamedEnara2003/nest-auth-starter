import {
  Body,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { AdminCreateUserDto } from '../dtos/admin-create-user.dto.js';
import { AdminUpdateUserDto } from '../dtos/admin-update-user.dto.js';
import {
  AdminUserDetailResponseDto,
  AdminUserResponseDto,
} from '../dtos/admin-user-response.dto.js';
import { ListAdminUsersQueryDto } from '../dtos/admin-users-query.dto.js';
import { AdminUsersService } from '../services/admin-users.service.js';

@AdminController('users')
export class AdminUsersController {
  constructor(private readonly adminUsersService: AdminUsersService) {}

  @Get()
  @ResponseMessage('response.admin.users.listRetrieved')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  @ApiOperation({
    summary: 'Retrieve paginated users (admin)',
    description:
      'Requires a valid Bearer access token with role `admin` or `super_admin`. Returns offset-paginated users with optional `status`, `role`, `search`, and allowlisted sorting.',
  })
  @ApiPaginatedResponse(AdminUserResponseDto, {
    type: 'offset',
    status: HttpStatus.OK,
    description: 'Paginated users retrieved successfully.',
    messageExample: 'Users retrieved successfully.',
    pathExample: '/api/v1/admin/users',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Invalid pagination, sort, or filter query parameter.',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/admin/users',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'Missing, expired, or revoked Bearer access token.',
    errorCode: [ErrorCode.AUTH_TOKEN_INVALID, ErrorCode.AUTH_TOKEN_EXPIRED],
    messageExample: 'Authentication is required.',
    pathExample: '/api/v1/admin/users',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Authenticated user does not hold `admin` or `super_admin` role.',
    errorCode: ErrorCode.AUTHZ_FORBIDDEN,
    messageExample: 'You do not have permission to perform this action.',
    pathExample: '/api/v1/admin/users',
  })
  findAll(
    @Query() query: ListAdminUsersQueryDto,
  ): Promise<Paginated<AdminUserResponseDto>> {
    return this.adminUsersService.findAll(query);
  }

  @Get(':id')
  @ResponseMessage('response.admin.users.retrieved')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  @ApiOperation({
    summary: 'Retrieve user by ID with sessions and OAuth accounts (admin)',
    description:
      'Requires `admin` or `super_admin`. Loads the user along with `user_sessions` and `user_oauth_accounts` (provider details).',
  })
  @ApiParam({
    name: 'id',
    description: 'UUIDv4 of the user.',
    type: String,
    format: 'uuid',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'User retrieved successfully.',
    model: AdminUserDetailResponseDto,
    messageExample: 'User retrieved successfully.',
    pathExample: '/api/v1/admin/users/550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'User does not exist or is deleted.',
    errorCode: ErrorCode.RESOURCE_NOT_FOUND,
    messageExample: 'The requested resource was not found.',
    pathExample: '/api/v1/admin/users/550e8400-e29b-41d4-a716-446655440000',
  })
  findById(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AdminUserDetailResponseDto> {
    return this.adminUsersService.findById(id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('response.admin.users.created')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Create a verified user (`user` or `admin` role only)',
    description:
      'Requires `admin` or `super_admin`. Creates an active user with `emailVerifiedAt` confirmed immediately. Assigning `admin` requires `super_admin`; `super_admin` cannot be assigned through this endpoint.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.CREATED,
    description: 'User created successfully.',
    model: AdminUserResponseDto,
    messageExample: 'User created successfully.',
    pathExample: '/api/v1/admin/users',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Validation failed (or disallowed role such as `super_admin`).',
    errorCode: ErrorCode.VALIDATION_FAILED,
    messageExample: 'Validation failed.',
    pathExample: '/api/v1/admin/users',
    includeValidationIssues: true,
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.CONFLICT,
    description: 'Email address is already registered.',
    errorCode: ErrorCode.AUTH_EMAIL_ALREADY_EXISTS,
    messageExample: 'The request conflicts with the current resource state.',
    pathExample: '/api/v1/admin/users',
  })
  create(
    @Body() dto: AdminCreateUserDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<AdminUserResponseDto> {
    return this.adminUsersService.create(dto, actor);
  }

  @Patch(':id')
  @ResponseMessage('response.admin.users.updated')
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: "Update a user's status and/or role (`user` or `admin` only)",
    description:
      'Requires `admin` or `super_admin`. Updates `status` (`active` / `suspended`) and/or `role` (`user` / `admin` only). Modifying `admin` accounts or assigning `admin` requires `super_admin`; `super_admin` targets and self-mutation are forbidden. Revokes active PostgreSQL and Redis sessions whenever `status` becomes `suspended` or `role` changes.',
  })
  @ApiParam({
    name: 'id',
    description: 'UUIDv4 of the user to update.',
    type: String,
    format: 'uuid',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'User updated successfully.',
    model: AdminUserResponseDto,
    messageExample: 'User updated successfully.',
    pathExample: '/api/v1/admin/users/550e8400-e29b-41d4-a716-446655440000',
  })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AdminUpdateUserDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<AdminUserResponseDto> {
    return this.adminUsersService.update(id, dto, actor);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  @ApiOriginCsrfHeader(false)
  @ApiOperation({
    summary: 'Delete a user (admin)',
    description:
      'Requires `admin` or `super_admin`. Soft-deletes the user, revokes all active sessions, and logs an audit event. Deleting `admin` accounts requires `super_admin`; `super_admin` targets and self-deletion are forbidden.',
  })
  @ApiParam({
    name: 'id',
    description: 'UUIDv4 of the user to delete.',
    type: String,
    format: 'uuid',
  })
  @ApiNoContentResponse({
    description: 'User deleted successfully.',
    headers: REQUEST_ID_RESPONSE_HEADER,
  })
  remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<void> {
    return this.adminUsersService.remove(id, actor);
  }
}
