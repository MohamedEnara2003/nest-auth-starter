import { applyDecorators, Controller, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '@common/decorators/roles.decorator.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { RolesGuard } from '@common/guards/roles.guard.js';
import { SWAGGER_BEARER_AUTH } from '@common/swagger/swagger.constants.js';

export const DEFAULT_ADMIN_ROLES: SystemRoleEnum[] = [
  SystemRoleEnum.ADMIN,
  SystemRoleEnum.SUPER_ADMIN,
];

export function AdminController(
  subPath: string,
  roles: SystemRoleEnum[] = DEFAULT_ADMIN_ROLES,
) {
  const normalized = subPath.replace(/^\/+/, '');
  return applyDecorators(
    Controller(`admin/${normalized}`),
    UseGuards(RolesGuard),
    Roles(roles),
    ApiBearerAuth(SWAGGER_BEARER_AUTH),
    ApiTags(`Admin - ${normalized}`),
  );
}
