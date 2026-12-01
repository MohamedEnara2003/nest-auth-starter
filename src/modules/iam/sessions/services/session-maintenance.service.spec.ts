import { ConfigService } from '@nestjs/config';
import { AppLogger } from '@common/logger/logger.service.js';
import { SessionRepository } from '../repositories/session.repository.js';
import { SessionRevocationWriter } from './session-revocation-writer.service.js';
import { SessionMaintenanceService } from './session-maintenance.service.js';

describe('SessionMaintenanceService', () => {
  let service: SessionMaintenanceService;
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let revocationWriter: {
    revokeMany: ReturnType<typeof vi.fn>;
    clearActiveMany: ReturnType<typeof vi.fn>;
  };
  let logger: { error: ReturnType<typeof vi.fn> };
  let query: Record<string, ReturnType<typeof vi.fn>>;
  const operations: string[] = [];

  beforeEach(() => {
    operations.length = 0;
    query = {
      select: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockReturnThis(),
      from: vi.fn().mockReturnThis(),
      whereInIds: vi.fn().mockReturnThis(),
      execute: vi.fn(async () => {
        operations.push('database-delete');
        return {};
      }),
    };
    repo = {
      createQueryBuilder: vi.fn(() => query),
      find: vi.fn().mockResolvedValue([]),
    };
    revocationWriter = {
      revokeMany: vi.fn(async (sessionIds: readonly string[]) => {
        operations.push(`redis-revoke:${sessionIds.join(',')}`);
      }),
      clearActiveMany: vi.fn(async (sessionIds: readonly string[]) => {
        operations.push(`redis-active-delete:${sessionIds.join(',')}`);
      }),
    };
    logger = { error: vi.fn() };
    service = new SessionMaintenanceService(
      repo as unknown as SessionRepository,
      revocationWriter as unknown as SessionRevocationWriter,
      logger as unknown as AppLogger,
      {
        getOrThrow: vi.fn().mockReturnValue(30),
      } as unknown as ConfigService,
      {
        set: vi.fn().mockResolvedValue('OK'),
      } as never,
    );
  });

  it('reconciles expired and revoked sessions in ordered pages', async () => {
    const firstPage = Array.from({ length: 500 }, (_, index) => ({
      id: `session-${index.toString().padStart(3, '0')}`,
    }));
    const secondPage = [{ id: 'session-500' }];
    const secondQuery = {
      ...query,
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue(secondPage),
    };
    query.getMany.mockResolvedValueOnce(firstPage);
    repo.createQueryBuilder
      .mockReturnValueOnce(query)
      .mockReturnValueOnce(secondQuery);

    await service.reconcileAuthState();

    expect(revocationWriter.revokeMany).toHaveBeenNthCalledWith(
      1,
      firstPage.map(({ id }) => id),
    );
    expect(revocationWriter.revokeMany).toHaveBeenNthCalledWith(2, [
      'session-500',
    ]);
    expect(secondQuery.andWhere).toHaveBeenCalledWith(
      'session.id > :lastId',
      { lastId: 'session-499' },
    );
  });

  it('deletes expired DB rows without rewriting their Redis fences', async () => {
    repo.find
      .mockImplementationOnce(async () => [{ id: 'expired-session' }])
      .mockResolvedValueOnce([]);

    await service.cleanupExpiredSessions();

    expect(operations).toEqual([
      'database-delete',
      'redis-active-delete:expired-session',
    ]);
    expect(query.whereInIds).toHaveBeenCalledWith(['expired-session']);
  });

  it.each([
    [
      'reconcileAuthState',
      'scheduledAuthStateReconciliation',
      'Session auth-state reconciliation failed',
    ],
    ['cleanupExpiredSessions', 'scheduledSessionCleanup', 'Expired session cleanup failed'],
  ] as const)('%s logs failures without rethrowing', async (operation, scheduledMethod, message) => {
    const failure = new Error('maintenance unavailable');
    vi.spyOn(service, operation).mockRejectedValue(failure);

    await expect(service[scheduledMethod]()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(message, failure.stack);
  });
});
