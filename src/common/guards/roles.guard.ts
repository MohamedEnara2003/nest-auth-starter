import { Roles } from '@common/decorators/roles.decorator.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import type { SystemRoleEnum } from '@common/enums/roles.enum.js';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<
      SystemRoleEnum[] | SystemRoleEnum | undefined
    >(Roles, [context.getHandler(), context.getClass()]);
    if (required === undefined) return true;

    const roles = Array.isArray(required) ? required : [required];
    if (roles.length === 0) return true;

    const user = context.switchToHttp().getRequest<FastifyRequest>().user;
    if (!user) throw AppException.unauthorized();

    if (user.role !== undefined && roles.includes(user.role)) return true;
    throw AppException.forbidden();
  }
}
