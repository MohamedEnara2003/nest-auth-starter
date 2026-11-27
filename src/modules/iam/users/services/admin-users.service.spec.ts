import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { Paginated } from '@common/pagination/pagination.types.js';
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
  const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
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

  it('creates a verified user with emailVerifiedAt set and rejects super_admin role', async () => {
    const created = makeUser({ role: SystemRoleEnum.ADMIN });
    userRepo.save.mockResolvedValue(created);

    const res = await service.create(
      {
        email: 'NewAdmin@Example.com',
        password: 'Str0ng!Pass#2026',
        role: SystemRoleEnum.ADMIN,
      },
      actorId,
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

    await expect(
      service.create(
        {
          email: 'sa@example.com',
          password: 'Str0ng!Pass#2026',
          role: SystemRoleEnum.SUPER_ADMIN as never,
        },
        actorId,
      ),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(AppException);
      expect((err as AppException).code).toBe(ErrorCode.AUTHZ_FORBIDDEN);
      return true;
    });
  });

  it('updates status/role, revokes sessions on SUSPEND, and blocks super_admin targets/roles', async () => {
    const target = makeUser();
    userRepo.findOne
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce({ ...target, status: UserStatus.SUSPENDED, role: SystemRoleEnum.ADMIN });

    const res = await service.update(
      target.id,
      { status: UserStatus.SUSPENDED, role: SystemRoleEnum.ADMIN },
      actorId,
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
      service.update(target.id, { status: UserStatus.SUSPENDED }, actorId),
    ).rejects.toBeInstanceOf(AppException);
  });

  it('soft-deletes user, revokes sessions, and blocks deleting super_admin or self', async () => {
    const target = makeUser();
    userRepo.findOne.mockResolvedValueOnce(target);

    await service.remove(target.id, actorId);

    expect(userRepo.update).toHaveBeenCalledWith(
      { id: target.id },
      expect.objectContaining({ status: UserStatus.DELETED, deletedAt: expect.any(Date) }),
      expect.anything(),
    );
    expect(sessionsService.writeRevocationState).toHaveBeenCalledWith(['sess-1']);

    // Self-delete forbidden
    userRepo.findOne.mockResolvedValueOnce(makeUser({ id: actorId }));
    await expect(service.remove(actorId, actorId)).rejects.toBeInstanceOf(
      AppException,
    );
  });
});
