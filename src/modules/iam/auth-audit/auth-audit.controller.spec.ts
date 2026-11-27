import 'reflect-metadata';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants.js';
import { HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Roles } from '@common/decorators/roles.decorator.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { RolesGuard } from '@common/guards/roles.guard.js';
import { AdminAuthAuditController } from './auth-audit.controller.js';

describe('AdminAuthAuditController', () => {
  const reflector = new Reflector();
  let service: {
    findAll: ReturnType<typeof vi.fn>;
    findById: ReturnType<typeof vi.fn>;
    deleteById: ReturnType<typeof vi.fn>;
  };
  let controller: AdminAuthAuditController;

  beforeEach(() => {
    service = {
      findAll: vi.fn(),
      findById: vi.fn(),
      deleteById: vi.fn(),
    };
    controller = new AdminAuthAuditController(service as never);
  });

  it('attaches /admin/auth-audit route prefix, RolesGuard, and default ADMIN/SUPER_ADMIN roles via @AdminController', () => {
    const controllerPath = Reflect.getMetadata(
      PATH_METADATA,
      AdminAuthAuditController,
    );
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AdminAuthAuditController,
    );
    const classRoles = reflector.get(Roles, AdminAuthAuditController);

    expect(controllerPath).toBe('admin/auth-audit');
    expect(guards).toContain(RolesGuard);
    expect(classRoles).toEqual([
      SystemRoleEnum.ADMIN,
      SystemRoleEnum.SUPER_ADMIN,
    ]);
  });

  it('restricts DELETE /admin/auth-audit/:id to SUPER_ADMIN only and returns 204 No Content', () => {
    const deleteHandler = AdminAuthAuditController.prototype.deleteById;
    const handlerRoles = reflector.getAllAndOverride(Roles, [
      deleteHandler,
      AdminAuthAuditController,
    ]);
    const httpCode = Reflect.getMetadata(HTTP_CODE_METADATA, deleteHandler);

    expect(handlerRoles).toEqual([SystemRoleEnum.SUPER_ADMIN]);
    expect(httpCode).toBe(HttpStatus.NO_CONTENT);
  });

  it('delegates findAll, findById, and deleteById to AdminAuthAuditService', async () => {
    const mockRecord = { id: '11111111-1111-4111-8111-111111111111' };
    const mockPage = {
      items: [mockRecord],
      meta: {
        paginationType: 'cursor' as const,
        limit: 20,
        nextCursor: null,
        previousCursor: null,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    };
    service.findAll.mockResolvedValue(mockPage);
    service.findById.mockResolvedValue(mockRecord);
    service.deleteById.mockResolvedValue(undefined);

    await expect(controller.findAll({ limit: 20 })).resolves.toEqual(mockPage);
    expect(service.findAll).toHaveBeenCalledWith({ limit: 20 });

    await expect(controller.findById(mockRecord.id)).resolves.toEqual(
      mockRecord,
    );
    expect(service.findById).toHaveBeenCalledWith(mockRecord.id);

    await expect(
      controller.deleteById(mockRecord.id, {
        userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        role: SystemRoleEnum.SUPER_ADMIN,
      }),
    ).resolves.toBeUndefined();
    expect(service.deleteById).toHaveBeenCalledWith(
      mockRecord.id,
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
  });
});
