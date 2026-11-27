import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { Paginated } from '@common/pagination/pagination.types.js';
import type { AuthenticatedUser } from '@common/types/authenticated-user.model.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { OAuthProvider } from '@modules/iam/oauth/enums/oauth-provider.enum.js';
import { SessionRevokeReason } from '@modules/iam/sessions/enums/session-revoke-reason.enum.js';
import {
  AdminUserDetailResponseDto,
  AdminUserResponseDto,
} from '../dtos/admin-user-response.dto.js';
import type { UserEntity } from '../entities/user.entity.js';
import { UserStatus } from '../enums/user-status.enum.js';
import { AdminUsersService } from './admin-users.service.js';

function makeUser(overrides: Partial<UserEntity> = {}): UserEntity {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'jane@example.com',
    emailVerifiedAt: new Date('2026-11-27T00:00:00.000Z'),
    displayName: 'Jane Doe',
    phone: null,
    avatarUrl: null,
    role: SystemRoleEnum.USER,
    twoFactorEnabled: false,
    status: UserStatus.ACTIVE,
    locale: SupportedLanguage.EN,
    lastLoginAt: null,
    signupIp: null,
    signupCountry: null,
    signupRegion: null,
    signupCity: null,
    signupTimezone: null,
    signupGeoSource: null,
    signupGeoResolvedAt: null,
    deletedAt: null,
    createdAt: new Date('2026-11-27T00:00:00.000Z'),
    updatedAt: new Date('2026-11-27T00:00:00.000Z'),
    ...overrides,
  };
}

describe('AdminUsersService', () => {
  const superAdminActor: AuthenticatedUser = {
    userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    sessionId: 'sess-super-admin',
    role: SystemRoleEnum.SUPER_ADMIN,
  };
  const adminActor: AuthenticatedUser = {
    userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    sessionId: 'sess-admin',
    role: SystemRoleEnum.ADMIN,
  };

  let userRepo: {
    findPaginated: ReturnType<typeof vi.fn>;
    findByIdWithRelations: ReturnType<typeof vi.fn>;
    findOne: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  let userCredentialRepo: { createCredential: ReturnType<typeof vi.fn> };
  let hashing: { hash: ReturnType<typeof vi.fn> };
  let sessionsService: {
    lockUserSessions: ReturnType<typeof vi.fn>;
    revokeUserSessionsInTransaction: ReturnType<typeof vi.fn>;
    writeRevocationState: ReturnType<typeof vi.fn>;
  };
  let transactions: {
    runInTransaction: ReturnType<typeof vi.fn>;
    afterCommit: ReturnType<typeof vi.fn>;
  };
  let authAudit: { recordInTransaction: ReturnType<typeof vi.fn> };
  let logger: { securityEvent: ReturnType<typeof vi.fn> };
  let service: AdminUsersService;

  beforeEach(() => {
    userRepo = {
      findPaginated: vi.fn(),
      findByIdWithRelations: vi.fn(),
      findOne: vi.fn(),
      save: vi.fn(),
      update: vi.fn(),
    };
    userCredentialRepo = { createCredential: vi.fn() };
    hashing = {
      hash: vi.fn().mockResolvedValue({ hash: 'argon-hash', pepperVersion: 1 }),
    };
    sessionsService = {
      lockUserSessions: vi.fn().mockResolvedValue(undefined),
      revokeUserSessionsInTransaction: vi.fn().mockResolvedValue(['sess-1']),
      writeRevocationState: vi.fn().mockResolvedValue(undefined),
    };
    const afterCommitCbs: Array<() => void> = [];
    transactions = {
      runInTransaction: vi.fn(async (work: (em: unknown) => Promise<unknown>) => {
        const res = await work({ tx: true });
        for (const cb of afterCommitCbs) cb();
        return res;
      }),
      afterCommit: vi.fn((_em: unknown, cb: () => void) => {
        afterCommitCbs.push(cb);
      }),
    };
    authAudit = { recordInTransaction: vi.fn() };
    logger = { securityEvent: vi.fn() };

    service = new AdminUsersService(
      userRepo as never,
      userCredentialRepo as never,
      hashing as never,
      sessionsService as never,
      transactions as never,
      authAudit as never,
      logger as never,
    );
  });

  it('returns offset-paginated AdminUserResponseDto from findAll', async () => {
    const user = makeUser();
    userRepo.findPaginated.mockResolvedValue(
      Paginated.offset([user], 1, 20, 1),
    );

    const res = await service.findAll({ page: 1, limit: 20 });

    expect(res).toBeInstanceOf(Paginated);
    expect(res.items[0]).toBeInstanceOf(AdminUserResponseDto);
    expect(res.meta.paginationType).toBe('offset');
  });

  it('returns user with user_sessions and user_oauth_accounts from findById', async () => {
    const user = makeUser({
      sessions: [
        {
          id: 'sess-1',
          userId: '11111111-1111-4111-8111-111111111111',
          ipAddress: '203.0.113.42',
          userAgent: 'Mozilla/5.0',
          createdAt: new Date('2026-11-27T00:00:00.000Z'),
          lastUsedAt: null,
          expiresAt: new Date('2026-12-01T00:00:00.000Z'),
          revokedAt: null,
          revokeReason: null,
        } as never,
      ],
      oauthAccounts: [
        {
          id: 'oauth-1',
          provider: OAuthProvider.GOOGLE,
          providerSubject: 'sub-123',
          providerEmail: 'jane@gmail.com',
          createdAt: new Date('2026-11-27T00:00:00.000Z'),
          lastLoginAt: null,
        } as never,
      ],
    });
    userRepo.findByIdWithRelations.mockResolvedValue(user);

    const res = await service.findById(user.id);

    expect(res).toBeInstanceOf(AdminUserDetailResponseDto);
    expect(res.sessions).toHaveLength(1);
    expect(res.sessions[0].ipAddress).toBe('203.0.113.0/24');
    expect(res.oauthAccounts).toHaveLength(1);
    expect(res.oauthAccounts[0].provider).toBe(OAuthProvider.GOOGLE);
    expect(res.oauthAccounts[0].providerSubject).toBe('sub-123');
  });

  it('allows SUPER_ADMIN to create an ADMIN user, allows ADMIN to create a USER, and blocks ADMIN from creating an ADMIN or SUPER_ADMIN', async () => {
    const createdAdmin = makeUser({ role: SystemRoleEnum.ADMIN });
    userRepo.save.mockResolvedValueOnce(createdAdmin);

    const res = await service.create(
      {
        email: 'NewAdmin@Example.com',
        password: 'Str0ng!Pass#2026',
        role: SystemRoleEnum.ADMIN,
      },
      superAdminActor,
    );

    expect(res.role).toBe(SystemRoleEnum.ADMIN);
    expect(userRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'newadmin@example.com',
        emailVerifiedAt: expect.any(Date),
        role: SystemRoleEnum.ADMIN,
        status: UserStatus.ACTIVE,
      }),
      expect.anything(),
    );
    expect(userCredentialRepo.createCredential).toHaveBeenCalledTimes(1);

    // ADMIN creating a regular USER succeeds
    userRepo.save.mockResolvedValueOnce(makeUser({ role: SystemRoleEnum.USER }));
    const createdRegular = await service.create(
      {
        email: 'member@example.com',
        password: 'Str0ng!Pass#2026',
        role: SystemRoleEnum.USER,
      },
      adminActor,
    );
    expect(createdRegular.role).toBe(SystemRoleEnum.USER);

    // ADMIN attempting to create an ADMIN is forbidden (403)
    await expect(
      service.create(
        {
          email: 'escalate@example.com',
          password: 'Str0ng!Pass#2026',
          role: SystemRoleEnum.ADMIN,
        },
        adminActor,
      ),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(AppException);
      expect((err as AppException).code).toBe(ErrorCode.AUTHZ_FORBIDDEN);
      return true;
    });

    // Even SUPER_ADMIN cannot create SUPER_ADMIN through this endpoint
    await expect(
      service.create(
        {
          email: 'sa@example.com',
          password: 'Str0ng!Pass#2026',
          role: SystemRoleEnum.SUPER_ADMIN as never,
        },
        superAdminActor,
      ),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(AppException);
      expect((err as AppException).code).toBe(ErrorCode.AUTHZ_FORBIDDEN);
      return true;
    });
  });

  it('forbids ADMIN from modifying or deleting peer ADMIN accounts, promoting USER to ADMIN, and forbids self-mutation', async () => {
    const peerAdmin = makeUser({
      id: '22222222-2222-4222-8222-222222222222',
      role: SystemRoleEnum.ADMIN,
    });
    const regularUser = makeUser({
      id: '33333333-3333-4333-8333-333333333333',
      role: SystemRoleEnum.USER,
    });

    // ADMIN trying to suspend a peer ADMIN -> 403
    userRepo.findOne.mockResolvedValueOnce(peerAdmin);
    await expect(
      service.update(
        peerAdmin.id,
        { status: UserStatus.SUSPENDED },
        adminActor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AUTHZ_FORBIDDEN });

    // ADMIN trying to promote a USER to ADMIN -> 403 before DB lookup
    await expect(
      service.update(
        regularUser.id,
        { role: SystemRoleEnum.ADMIN },
        adminActor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AUTHZ_FORBIDDEN });

    // ADMIN trying to delete a peer ADMIN -> 403
    userRepo.findOne.mockResolvedValueOnce(peerAdmin);
    await expect(
      service.remove(peerAdmin.id, adminActor),
    ).rejects.toMatchObject({ code: ErrorCode.AUTHZ_FORBIDDEN });

    // SUPER_ADMIN trying to update self -> 403
    userRepo.findOne.mockResolvedValueOnce(
      makeUser({ id: superAdminActor.userId, role: SystemRoleEnum.SUPER_ADMIN }),
    );
    await expect(
      service.update(
        superAdminActor.userId,
        { status: UserStatus.SUSPENDED },
        superAdminActor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AUTHZ_FORBIDDEN });

    // ADMIN trying to update self -> 403
    userRepo.findOne.mockResolvedValueOnce(
      makeUser({ id: adminActor.userId, role: SystemRoleEnum.ADMIN }),
    );
    await expect(
      service.update(
        adminActor.userId,
        { role: SystemRoleEnum.USER },
        adminActor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AUTHZ_FORBIDDEN });
  });

  it('revokes PostgreSQL and Redis sessions with ROLE_CHANGED when SUPER_ADMIN changes a user role even without suspending', async () => {
    const targetAdmin = makeUser({
      id: '44444444-4444-4444-8444-444444444444',
      role: SystemRoleEnum.ADMIN,
      status: UserStatus.ACTIVE,
    });
    userRepo.findOne
      .mockResolvedValueOnce(targetAdmin)
      .mockResolvedValueOnce(
        makeUser({
          id: targetAdmin.id,
          role: SystemRoleEnum.USER,
          status: UserStatus.ACTIVE,
        }),
      );

    const res = await service.update(
      targetAdmin.id,
      { role: SystemRoleEnum.USER },
      superAdminActor,
    );

    expect(res.role).toBe(SystemRoleEnum.USER);
    expect(sessionsService.lockUserSessions).toHaveBeenCalledWith(
      targetAdmin.id,
      expect.anything(),
    );
    expect(sessionsService.revokeUserSessionsInTransaction).toHaveBeenCalledWith(
      targetAdmin.id,
      SessionRevokeReason.ROLE_CHANGED,
      expect.anything(),
    );
    expect(sessionsService.writeRevocationState).toHaveBeenCalledWith(['sess-1']);
  });

  it('updates status/role, revokes sessions on SUSPEND, and blocks super_admin targets', async () => {
    const target = makeUser();
    userRepo.findOne
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(
        makeUser({
          status: UserStatus.SUSPENDED,
          role: SystemRoleEnum.ADMIN,
        }),
      );

    const res = await service.update(
      target.id,
      { status: UserStatus.SUSPENDED, role: SystemRoleEnum.ADMIN },
      superAdminActor,
    );

    expect(res.status).toBe(UserStatus.SUSPENDED);
    expect(sessionsService.revokeUserSessionsInTransaction).toHaveBeenCalledWith(
      target.id,
      SessionRevokeReason.ACCOUNT_SUSPENDED,
      expect.anything(),
    );
    expect(sessionsService.writeRevocationState).toHaveBeenCalledWith(['sess-1']);

    userRepo.findOne.mockResolvedValueOnce(
      makeUser({ role: SystemRoleEnum.SUPER_ADMIN }),
    );
    await expect(
      service.update(
        target.id,
        { status: UserStatus.SUSPENDED },
        superAdminActor,
      ),
    ).rejects.toBeInstanceOf(AppException);
  });

  it('soft-deletes user, revokes sessions, and blocks deleting super_admin or self', async () => {
    const target = makeUser();
    userRepo.findOne.mockResolvedValueOnce(target);

    await service.remove(target.id, superAdminActor);

    expect(userRepo.update).toHaveBeenCalledWith(
      { id: target.id },
      expect.objectContaining({
        status: UserStatus.DELETED,
        deletedAt: expect.any(Date),
      }),
      expect.anything(),
    );
    expect(sessionsService.writeRevocationState).toHaveBeenCalledWith(['sess-1']);

    // Self-delete forbidden
    userRepo.findOne.mockResolvedValueOnce(
      makeUser({ id: superAdminActor.userId }),
    );
    await expect(
      service.remove(superAdminActor.userId, superAdminActor),
    ).rejects.toBeInstanceOf(AppException);
  });
});
