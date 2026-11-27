import { DeviceTypeEnum } from '@common/enums/device.enum.js';
import { SessionRepository } from './repositories/session.repository.js';
import { SessionsService } from './sessions.service.js';
import { SessionRevokeReason } from './enums/session-revoke-reason.enum.js';
import { SessionRevocationWriter } from './services/session-revocation-writer.service.js';

describe('SessionsService', () => {
  let service: SessionsService;
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let revocationWriter: { revokeMany: ReturnType<typeof vi.fn> };
  let transactions: { runInTransaction: ReturnType<typeof vi.fn> };
  let authAudit: { recordInTransaction: ReturnType<typeof vi.fn> };
  const operations: string[] = [];

  beforeEach(() => {
    operations.length = 0;
    repo = {
      update: vi.fn(async () => {
        operations.push('database-update');
        return { affected: 1 };
      }),
      findOne: vi.fn(),
      find: vi.fn().mockResolvedValue([
        { id: 'oldest-session' },
        { id: 'middle-session' },
        { id: 'newest-session' },
      ]),
    };
    revocationWriter = {
      revokeMany: vi.fn(async (sessionIds: readonly string[]) => {
        operations.push(`redis-revoke:${sessionIds.join(',')}`);
      }),
    };
    transactions = {
      runInTransaction: vi.fn(async (work: (em: unknown) => Promise<unknown>) =>
        work('tx-manager'),
      ),
    };
    authAudit = {
      recordInTransaction: vi.fn().mockResolvedValue(undefined),
    };
    service = new SessionsService(
      repo as unknown as SessionRepository,
      revocationWriter as unknown as SessionRevocationWriter,
      transactions as never,
      authAudit as never,
    );
  });

  it('updates PostgreSQL before delegating Redis revocation state', async () => {
    await service.revokeSession('session-id', SessionRevokeReason.LOGOUT);

    expect(operations).toEqual([
      'database-update',
      'redis-revoke:session-id',
    ]);
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'session-id', revokedAt: expect.any(Object) },
      expect.objectContaining({
        revokedAt: expect.any(Date),
        revokeReason: SessionRevokeReason.LOGOUT,
        revokedBy: null,
      }),
    );
  });

  it('records the user who initiated a session revocation', async () => {
    await service.revokeSession(
      'session-id',
      SessionRevokeReason.LOGOUT,
      'user-id',
    );

    expect(repo.update).toHaveBeenCalledWith(
      { id: 'session-id', revokedAt: expect.any(Object) },
      expect.objectContaining({
        revokeReason: SessionRevokeReason.LOGOUT,
        revokedBy: 'user-id',
      }),
    );
  });

  it('records the owner as actor for an authorized per-user revocation', async () => {
    repo.findOne.mockResolvedValue({ id: 'session-id', userId: 'user-id' });

    await service.revokeSessionForUser(
      'session-id',
      'user-id',
      SessionRevokeReason.LOGOUT,
    );

    expect(repo.update).toHaveBeenCalledWith(
      { id: 'session-id', revokedAt: expect.any(Object) },
      expect.objectContaining({ revokedBy: 'user-id' }),
      'tx-manager',
    );
    expect(authAudit.recordInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'session_revoked',
        userId: 'user-id',
        sessionId: 'session-id',
      }),
      'tx-manager',
    );
  });

  it('serializes session-limit enforcement and marks oldest sessions in the transaction', async () => {
    const manager = { query: vi.fn().mockResolvedValue([{ id: 'user-id' }]) };

    await service.lockUserSessions('user-id', manager as never);
    const evicted = await service.enforceActiveSessionLimitInTransaction(
      'user-id',
      2,
      manager as never,
    );

    expect(manager.query).toHaveBeenCalledWith(
      'SELECT id FROM users WHERE id = $1 FOR UPDATE',
      ['user-id'],
    );
    expect(evicted).toEqual(['oldest-session']);
    expect(repo.update).toHaveBeenCalledWith(
      ['oldest-session'],
      expect.objectContaining({
        revokedAt: expect.any(Date),
        revokeReason: SessionRevokeReason.MAX_SESSIONS_EXCEEDED,
        revokedBy: 'user-id',
      }),
      manager,
    );
  });

  it('lists active user sessions with masked IP and sanitized device projection', async () => {
    const createdAt = new Date('2026-11-22T10:00:00.000Z');
    const lastUsedAt = new Date('2026-11-22T11:00:00.000Z');
    const expiresAt = new Date('2026-11-29T10:00:00.000Z');
    repo.find.mockResolvedValue([
      {
        id: 'session-current',
        ipAddress: '198.51.100.77',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
        createdAt,
        lastUsedAt,
        expiresAt,
      },
      {
        id: 'session-other',
        ipAddress: '2001:db8:85a3::8a2e:370:7334',
        userAgent: null,
        createdAt,
        lastUsedAt: null,
        expiresAt,
      },
    ]);

    const result = await service.listActiveForUser('user-1', 'session-current');

    expect(repo.find).toHaveBeenCalledWith({
      select: {
        id: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
      },
      where: {
        userId: 'user-1',
        revokedAt: expect.any(Object),
        expiresAt: expect.any(Object),
      },
      order: { createdAt: 'DESC' },
    });
    expect(result).toEqual([
      {
        id: 'session-current',
        isCurrent: true,
        ipAddress: '198.51.100.0/24',
        deviceInfo: {
          browser: 'Chrome 130',
          operatingSystem: 'Windows NT 10.0',
          deviceType: DeviceTypeEnum.DESKTOP,
        },
        createdAt,
        lastUsedAt,
        expiresAt,
      },
      {
        id: 'session-other',
        isCurrent: false,
        ipAddress: '2001:db8:85a3::/64',
        deviceInfo: {
          browser: 'Unknown Browser',
          operatingSystem: 'Unknown OS',
          deviceType: DeviceTypeEnum.DESKTOP,
        },
        createdAt,
        lastUsedAt: null,
        expiresAt,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('Mozilla');
    expect(JSON.stringify(result)).not.toContain('198.51.100.77');
  });
});
