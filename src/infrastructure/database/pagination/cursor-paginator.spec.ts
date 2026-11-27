import type { SelectQueryBuilder } from 'typeorm';
import { AppException } from '@common/exceptions/app.exception.js';
import { CursorCodec } from '@common/pagination/cursor.codec.js';
import { paginateCursor } from './cursor-paginator.js';
import type { SortColumnMap } from './pagination-sort.helper.js';

const ALLOWLIST: SortColumnMap = {
  createdAt: {
    property: 'audit.createdAt',
    column: 'audit.created_at',
    cursorSafe: true,
    valueType: 'timestamptz',
    tieBreakerProperty: 'audit.id',
    tieBreakerColumn: 'audit.id',
    tieBreakerType: 'uuid',
  },
  eventType: {
    property: 'audit.eventType',
    column: 'audit.event_type',
    cursorSafe: false,
    valueType: 'text',
    tieBreakerProperty: 'audit.id',
    tieBreakerColumn: 'audit.id',
    tieBreakerType: 'uuid',
  },
};

function createMockQb(
  entities: Array<{ id: string }>,
  raw: Array<{ cursor_ts: string }>,
) {
  const qb = {
    andWhere: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    addSelect: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    getRawAndEntities: vi.fn().mockResolvedValue({ entities, raw }),
  };
  return qb as unknown as SelectQueryBuilder<{ id: string }> & typeof qb;
}

describe('paginateCursor', () => {
  it('throws a programmer error when hasToManyJoin is true', async () => {
    const qb = createMockQb([], []);

    await expect(
      paginateCursor(qb, {
        limit: 10,
        hasToManyJoin: true,
        allowlist: ALLOWLIST,
        defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
      }),
    ).rejects.toThrow(/hasToManyJoin must be false/i);
  });

  it('rejects non-cursorSafe sort columns with 400 validation.sortBy.invalid', async () => {
    const qb = createMockQb([], []);

    await expect(
      paginateCursor(qb, {
        limit: 10,
        hasToManyJoin: false,
        sort: { sortBy: 'eventType' },
        allowlist: ALLOWLIST,
        defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).issues).toEqual([
        { field: 'sortBy', message: 'validation.sortBy.invalid' },
      ]);
      return true;
    });
  });

  it('slices limit + 1 on forward pagination and encodes UTC cursor_ts with client direction', async () => {
    const id1 = '11111111-1111-4111-8111-111111111111';
    const id2 = '22222222-2222-4222-8222-222222222222';
    const id3 = '33333333-3333-4333-8333-333333333333';
    const qb = createMockQb(
      [{ id: id1 }, { id: id2 }, { id: id3 }],
      [
        { cursor_ts: '2026-11-27T01:00:03.000001Z' },
        { cursor_ts: '2026-11-27T01:00:02.000001Z' },
        { cursor_ts: '2026-11-27T01:00:01.000001Z' },
      ],
    );

    const result = await paginateCursor(qb, {
      limit: 2,
      hasToManyJoin: false,
      allowlist: ALLOWLIST,
      defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
    });

    expect(qb.limit).toHaveBeenCalledWith(3);
    expect(result.items.map((i) => i.id)).toEqual([id1, id2]);
    expect(result.meta).toEqual(
      expect.objectContaining({
        paginationType: 'cursor',
        limit: 2,
        hasNextPage: true,
        hasPreviousPage: false,
        previousCursor: null,
      }),
    );

    const next = CursorCodec.decode(
      (result.meta as { nextCursor: string }).nextCursor,
      { sortKey: 'createdAt', direction: 'DESC', field: 'after' },
    );
    expect(next).toEqual({
      v: '2026-11-27T01:00:02.000001Z',
      id: id2,
      s: 'createdAt',
      d: 'DESC',
    });
  });

  it('reverses both raw rows and entities on backward (before) pagination and keeps client d', async () => {
    const id1 = '11111111-1111-4111-8111-111111111111';
    const id2 = '22222222-2222-4222-8222-222222222222';
    const id3 = '33333333-3333-4333-8333-333333333333';
    const beforeToken = CursorCodec.encode({
      v: '2026-11-27T01:00:00.000001Z',
      id: '00000000-0000-4000-8000-000000000000',
      s: 'createdAt',
      d: 'DESC',
    });

    // SQL runs ASC for `before`; returns oldest-first [id2, id1, id3(extra)]
    const qb = createMockQb(
      [{ id: id2 }, { id: id1 }, { id: id3 }],
      [
        { cursor_ts: '2026-11-27T01:00:02.000001Z' },
        { cursor_ts: '2026-11-27T01:00:01.000001Z' },
        { cursor_ts: '2026-11-27T01:00:03.000001Z' },
      ],
    );

    const result = await paginateCursor(qb, {
      limit: 2,
      before: beforeToken,
      hasToManyJoin: false,
      allowlist: ALLOWLIST,
      defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
    });

    expect(qb.orderBy).toHaveBeenCalledWith('audit.created_at', 'ASC');
    // Reversed back to client's DESC order: [id1, id2]
    expect(result.items.map((i) => i.id)).toEqual([id1, id2]);
    expect(result.meta).toEqual(
      expect.objectContaining({
        paginationType: 'cursor',
        hasNextPage: true,
        hasPreviousPage: true,
      }),
    );

    const prevDecoded = CursorCodec.decode(
      (result.meta as { previousCursor: string }).previousCursor,
      { sortKey: 'createdAt', direction: 'DESC', field: 'before' },
    );
    expect(prevDecoded.id).toBe(id1);
    expect(prevDecoded.d).toBe('DESC');
  });
});
