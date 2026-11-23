import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { PUBLIC_KEY } from '@common/decorators/public.decorator.js';
import { CustomJwtService } from '@infrastructure/jwt/custom-jwt.service.js';
import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { RedisUnavailableError } from '@infrastructure/redis/redis.errors.js';

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: CustomJwtService,
    private readonly authState: AuthStateService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const authorization = request.headers.authorization;
    const match =
      typeof authorization === 'string'
        ? /^Bearer\s+(\S+)$/i.exec(authorization)
        : null;
    if (!match) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }

    const payload = await this.jwt.verifyAccessToken(match[1]);
    let authState: Awaited<ReturnType<AuthStateService['getSnapshot']>>;
    try {
      authState = await this.authState.getSnapshot(payload.sid);
    } catch (error) {
      if (error instanceof RedisUnavailableError) {
        throw AppException.serviceUnavailable();
      }
      throw error;
    }
    if (
      authState.revoked ||
      authState.activeJti === null ||
      authState.activeJti !== payload.jti
    ) {
      throw AppException.unauthorized(ErrorCode.AUTH_TOKEN_INVALID);
    }

    request.user = {
      userId: payload.sub,
      sessionId: payload.sid,
      role: payload.role,
    };
    return true;
  }
}
