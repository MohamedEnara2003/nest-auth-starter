import { AppException } from '@common/exceptions/app.exception.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Roles } from '@common/decorators/roles.decorator.js';
import { RolesGuard } from './roles.guard.js';

class NoRoleController {
  noMetadata(this: void): void {}
}

@Roles(SystemRoleEnum.USER)
class RoleController {
  classRole(this: void): void {}

  @Roles(SystemRoleEnum.ADMIN)
  handlerOverride(this: void): void {}
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  function makeContext(
    controller: Function,
    handler: Function,
    user?: { userId: string; sessionId: string; role?: SystemRoleEnum },
  ): ExecutionContext {
    const request = { user };
    return {
      getClass: () => controller,
      getHandler: () => handler,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  }

  async function expectStatus(
    context: ExecutionContext,
    statusCode: number,
  ): Promise<void> {
    const error = await Promise.resolve()
      .then(() => guard.canActivate(context))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).getStatus()).toBe(statusCode);
  }

  it('allows requests when no role metadata is present', async () => {
    expect(
      guard.canActivate(
        makeContext(NoRoleController, NoRoleController.prototype.noMetadata),
      ),
    ).toBe(true);
  });

  it('uses handler metadata in preference to class metadata', async () => {
    const handler = RoleController.prototype.handlerOverride;
    expect(
      guard.canActivate(
        makeContext(RoleController, handler, {
          userId: 'user-id',
          sessionId: 'session-id',
          role: SystemRoleEnum.ADMIN,
        }),
      ),
    ).toBe(true);
    await expectStatus(
      makeContext(RoleController, handler, {
        userId: 'user-id',
        sessionId: 'session-id',
        role: SystemRoleEnum.USER,
      }),
      403,
    );
  });

  it('uses class metadata when a handler has no role override', async () => {
    expect(
      guard.canActivate(
        makeContext(RoleController, RoleController.prototype.classRole, {
          userId: 'user-id',
          sessionId: 'session-id',
          role: SystemRoleEnum.USER,
        }),
      ),
    ).toBe(true);
  });

  it('returns 401 when role metadata exists but the user is missing', async () => {
    await expectStatus(
      makeContext(RoleController, RoleController.prototype.classRole),
      401,
    );
  });

  it('returns 403 when an authenticated user has no matching role', async () => {
    const handler = RoleController.prototype.handlerOverride;
    await expectStatus(
      makeContext(RoleController, handler, {
        userId: 'user-id',
        sessionId: 'session-id',
      }),
      403,
    );
    await expectStatus(
      makeContext(RoleController, handler, {
        userId: 'user-id',
        sessionId: 'session-id',
        role: SystemRoleEnum.USER,
      }),
      403,
    );
  });
});
