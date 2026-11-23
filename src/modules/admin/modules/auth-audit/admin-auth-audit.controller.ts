import {
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
} from '@nestjs/common';
import {
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { AuthThrottle } from '@common/decorators/auth-throttle.decorator.js';
import { CurrentUser } from '@common/decorators/current-user.decorator.js';
import { ResponseMessage } from '@common/decorators/response-message.decorator.js';
import { Roles } from '@common/decorators/roles.decorator.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { AdminController } from '../../decorators/admin-controller.decorator.js';
import { AdminAuthAuditService } from './admin-auth-audit.service.js';
import { AuthAuditRecordResponseDto } from './dto/auth-audit-record-response.dto.js';

@AdminController('auth-audit')
export class AdminAuthAuditController {
  constructor(private readonly adminAuthAuditService: AdminAuthAuditService) {}

  @Get()
  @ResponseMessage('response.admin.authAudit.listRetrieved')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  @ApiOperation({ summary: 'Retrieve all authentication audit log records' })
  @ApiOkResponse({ type: AuthAuditRecordResponseDto, isArray: true })
  findAll(): Promise<AuthAuditRecordResponseDto[]> {
    return this.adminAuthAuditService.findAll();
  }

  @Get(':id')
  @ResponseMessage('response.admin.authAudit.retrieved')
  @AuthThrottle('authUserIp', 'authUserIdentifier')
  @ApiOperation({ summary: 'Retrieve an authentication audit log record by ID' })
  @ApiOkResponse({ type: AuthAuditRecordResponseDto })
  @ApiNotFoundResponse({ description: 'Authentication audit log record not found' })
  findById(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AuthAuditRecordResponseDto> {
    return this.adminAuthAuditService.findById(id);
  }

  @Delete(':id')
  @Roles([SystemRoleEnum.SUPER_ADMIN])
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthThrottle('authSensitiveIp', 'authSensitiveIdentifier')
  @ApiOperation({ summary: 'Delete an authentication audit log record by ID' })
  @ApiNoContentResponse({ description: 'Authentication audit log record deleted' })
  @ApiNotFoundResponse({ description: 'Authentication audit log record not found' })
  deleteById(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    return this.adminAuthAuditService.deleteById(id, user.userId);
  }
}
