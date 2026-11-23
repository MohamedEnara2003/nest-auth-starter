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
import { RevokeSessionsQueryDto } from './dtos/revoke-sessions-query.dto.js';
import { SessionsService } from './sessions.service.js';
import { CurrentUser } from '@common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { SessionRevokeReason } from './enums/session-revoke-reason.enum.js';
import { CookieService } from '@infrastructure/cookies/cookie.service.js';
import type { FastifyReply } from 'fastify';
import { AuthThrottle } from '@common/decorators/auth-throttle.decorator.js';
import { ResponseMessage } from '@common/decorators/response-message.decorator.js';

@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly sessionsService: SessionsService,
    private readonly cookieService: CookieService,
  ) {}

  @Get()
  @ResponseMessage('response.sessions.listRetrieved')
  @AuthThrottle('authSessionsIp')
  listSessions(@CurrentUser() user: AuthenticatedUser) {
  return this.sessionsService.listActiveForUser(user.userId, user.sessionId);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthThrottle('authSessionsIp')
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
