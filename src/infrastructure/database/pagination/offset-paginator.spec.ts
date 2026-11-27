import { QueryFailedError, type SelectQueryBuilder } from 'typeorm';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { MAX_OFFSET } from '@common/pagination/pagination.constants.js';
import { paginateOffset } from './offset-paginator.js';
import type { SortColumnMap } from './pagination-sort.helper.js';

const ALLOWLIST: SortColumnMap = {
  createdAt: {
    property: 'item.createdAt',
    column: 'item.created_at',
    cursorSafe: true,
    valueType: 'timestamptz',
    tieBreakerProperty: 'item.id',
    tieBreakerColumn: 'item.id',
    tieBreakerType: 'uuid',
  },
};

function createMockQb(items: unknown[], total: number) {
  const qb = {
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    offset: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    take: vi.fn().mockReturnThis(),
    getManyAndCount: vi.fn().mockResolvedValue([items, total]),
  };
  return qb as unknown as SelectQueryBuilder<{ id: string }> & typeof qb;
}

describe('paginateOffset', () => {
  it('returns offset Paginated result using limit-offset mode and DB columns', async () => {
    const qb = createMockQb([{ id: '1' }, { id: '2' }], 25);

    const result = await paginateOffset(qb, {
      page: 2,
      limit: 10,
      allowlist: ALLOWLIST,
      defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
    });

    expect(qb.orderBy).toHaveBeenCalledWith('item.created_at', 'DESC');
    expect(qb.addOrderBy).toHaveBeenCalledWith('item.id', 'DESC');
    expect(qb.offset).toHaveBeenCalledWith(10);
    expect(qb.limit).toHaveBeenCalledWith(10);
    expect(result.meta).toEqual({
      paginationType: 'offset',
      page: 2,
      limit: 10,
      totalItems: 25,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: true,
    });
  });

  it('uses ORM property paths in skip-take mode', async () => {
    const qb = createMockQb([], 0);

    const result = await paginateOffset(qb, {
      page: 1,
      limit: 20,
      mode: 'skip-take',
      allowlist: ALLOWLIST,
      defaultSort: { sortKey: 'createdAt', direction: 'ASC' },
    });

    expect(qb.orderBy).toHaveBeenCalledWith('item.createdAt', 'ASC');
    expect(qb.addOrderBy).toHaveBeenCalledWith('item.id', 'ASC');
    expect(qb.skip).toHaveBeenCalledWith(0);
    expect(qb.take).toHaveBeenCalledWith(20);
    expect(result.meta).toEqual({
      paginationType: 'offset',
      page: 1,
      limit: 20,
      totalItems: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
    });
  });

  it('rejects page * limit > MAX_OFFSET with 400 validation.page.invalid', async () => {
    const qb = createMockQb([], 0);

    await expect(
      paginateOffset(qb, {
        page: MAX_OFFSET / 10 + 1,
        limit: 10,
        allowlist: ALLOWLIST,
        defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).issues).toEqual([
        { field: 'page', message: 'validation.page.invalid' },
      ]);
      return true;
    });
    expect(qb.getManyAndCount).not.toHaveBeenCalled();
  });

  it('throws a programmer error when timeoutMs is set without an active transaction', async () => {
    const qb = createMockQb([], 0);

    await expect(
      paginateOffset(qb, {
        page: 1,
        limit: 20,
        timeoutMs: 1000,
        allowlist: ALLOWLIST,
        defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
      }),
    ).rejects.toThrow(/requires an active caller transaction/i);
  });

  it('translates SQLSTATE 57014 into AppException.databaseTimeout without masking it with restore', async () => {
    const qb = createMockQb([], 0);
    const timeoutErr = new QueryFailedError('SELECT 1', [], {
      code: '57014',
    } as unknown as Error);
    qb.getManyAndCount.mockRejectedValue(timeoutErr);

    const query = vi
      .fn()
      .mockResolvedValueOnce([{ currentTimeout: '0' }])
      .mockResolvedValueOnce([]);
    const em = {
      query,
      queryRunner: { isTransactionActive: true },
    } as never;

    await expect(
      paginateOffset(qb, {
        page: 1,
        limit: 20,
        timeoutMs: 500,
        entityManager: em,
        allowlist: ALLOWLIST,
        defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).getStatus()).toBe(503);
      expect((error as AppException).code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
      expect((error as AppException).retryAfterMs).toBe(5000);
      return true;
    });

    // Only SELECT current_setting and set_config(timeoutMs); NO restore call after error!
    expect(query).toHaveBeenCalledTimes(2);
  });
});
