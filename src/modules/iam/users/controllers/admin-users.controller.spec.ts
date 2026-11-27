import 'reflect-metadata';
import { type ArgumentMetadata, HttpStatus } from '@nestjs/common';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { Roles } from '@common/decorators/roles.decorator.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { RolesGuard } from '@common/guards/roles.guard.js';
import { CustomValidationPipe } from '@common/pipes/custom-validation.pipe.js';
import { AdminCreateUserDto } from '../dtos/admin-create-user.dto.js';
import { AdminUpdateUserDto } from '../dtos/admin-update-user.dto.js';
import { AdminUsersController } from './admin-users.controller.js';

describe('AdminUsersController', () => {
  const reflector = new Reflector();
  const pipe = new CustomValidationPipe();

  it('exposes /admin/users with RolesGuard and ADMIN/SUPER_ADMIN roles', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AdminUsersController)).toBe(
      'admin/users',
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminUsersController),
    ).toContain(RolesGuard);
    expect(reflector.get(Roles, AdminUsersController)).toEqual([
      SystemRoleEnum.ADMIN,
      SystemRoleEnum.SUPER_ADMIN,
    ]);
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        AdminUsersController.prototype.remove,
      ),
    ).toBe(HttpStatus.NO_CONTENT);
  });

  it('rejects super_admin role in AdminCreateUserDto and AdminUpdateUserDto', async () => {
    const createMeta: ArgumentMetadata = {
      type: 'body',
      metatype: AdminCreateUserDto,
    };
    const updateMeta: ArgumentMetadata = {
      type: 'body',
      metatype: AdminUpdateUserDto,
    };

    await expect(
      pipe.transform(
        {
          email: 'sa@example.com',
          password: 'Str0ng!Pass#2026',
          role: SystemRoleEnum.SUPER_ADMIN,
        },
        createMeta,
      ),
    ).rejects.toBeInstanceOf(AppException);

    await expect(
      pipe.transform({ role: SystemRoleEnum.SUPER_ADMIN }, updateMeta),
    ).rejects.toBeInstanceOf(AppException);
  });

  it('forwards full AuthenticatedUser actor context (including role) to AdminUsersService', async () => {
    const mockService = {
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      remove: vi.fn().mockResolvedValue(undefined),
    };
    const controller = new AdminUsersController(mockService as never);
    const actor = {
      userId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
      role: SystemRoleEnum.ADMIN,
    };

    await controller.create(
      { email: 'u@example.com', password: 'Str0ng!Pass#2026' },
      actor,
    );
    await controller.update('target-id', { status: undefined }, actor);
    await controller.remove('target-id', actor);

    expect(mockService.create).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'u@example.com' }),
      actor,
    );
    expect(mockService.update).toHaveBeenCalledWith(
      'target-id',
      { status: undefined },
      actor,
    );
    expect(mockService.remove).toHaveBeenCalledWith('target-id', actor);
  });
});
