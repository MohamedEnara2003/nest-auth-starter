import type { EntityManager, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { AppException } from '@common/exceptions/app.exception.js';
import { CursorCodec } from '@common/pagination/cursor.codec.js';
import { Paginated } from '@common/pagination/pagination.types.js';
import { runWithStatementTimeout } from './db-timeout.util.js';
import {
  applyAllowlistedSort,
  resolveSortSpec,
  type DefaultSortConfig,
  type SortColumnMap,
  type SortColumnSpec,
  type SortInput,
} from './pagination-sort.helper.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTEGER_PATTERN = /^-?\d+$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

const CURSOR_TS_ALIAS = 'cursor_ts';

export interface CursorPaginateOptions {
  limit: number;
  after?: string;
  before?: string;
  hasToManyJoin: boolean;
  sort?: SortInput;
  allowlist: SortColumnMap;
  defaultSort: DefaultSortConfig;
  timeoutMs?: number;
  entityManager?: EntityManager;
  validateValue?: (value: string) => boolean;
  validateId?: (id: string) => boolean;
}

function defaultValueValidator(
  valueType: SortColumnSpec['valueType'],
): (value: string) => boolean {
  if (valueType === 'timestamptz') {
    return (value) => ISO_TIMESTAMP_PATTERN.test(value);
  }
  if (valueType === 'integer') {
    return (value) => INTEGER_PATTERN.test(value);
  }
  return (value) => value.length > 0;
}

function defaultIdValidator(
  tieBreakerType: SortColumnSpec['tieBreakerType'],
): (id: string) => boolean {
  if (tieBreakerType === 'uuid') {
    return (id) => UUID_PATTERN.test(id);
  }
  return (id) => INTEGER_PATTERN.test(id);
}

function readEntityProperty(
  entity: ObjectLiteral,
  columnOrProperty: string,
): string {
  const parts = columnOrProperty.split('.');
  const rawName = parts[parts.length - 1];
  const camelName = rawName.replace(/_([a-z])/g, (_, ch: string) =>
    ch.toUpperCase(),
  );
  const value = entity[camelName] ?? entity[rawName];
  return String(value);
}

export async function paginateCursor<TEntity extends ObjectLiteral>(
  qb: SelectQueryBuilder<TEntity>,
  options: CursorPaginateOptions,
): Promise<Paginated<TEntity>> {
  const {
    limit,
    after,
    before,
    hasToManyJoin,
    sort = {},
    allowlist,
    defaultSort,
    timeoutMs,
    entityManager,
    validateValue,
    validateId,
  } = options;

  if (hasToManyJoin) {
    throw new Error(
      'paginateCursor supports flat queries only (hasToManyJoin must be false)',
    );
  }

  const resolved = resolveSortSpec(sort, allowlist, defaultSort);
  const { sortKey, direction, spec } = resolved;

  if (!spec.cursorSafe) {
    throw AppException.validationFailed([
      { field: 'sortBy', message: 'validation.sortBy.invalid' },
    ]);
  }

  const activeToken = after ?? before;
  const isBackward = before !== undefined;
  const field: 'after' | 'before' = isBackward ? 'before' : 'after';

  const decoded =
    activeToken !== undefined
      ? CursorCodec.decode(activeToken, {
          sortKey,
          direction,
          field,
          validateValue: validateValue ?? defaultValueValidator(spec.valueType),
          validateId: validateId ?? defaultIdValidator(spec.tieBreakerType),
        })
      : undefined;

  const sqlDirection = isBackward
    ? direction === 'DESC'
      ? 'ASC'
      : 'DESC'
    : direction;

  if (decoded !== undefined) {
    const comparator = sqlDirection === 'DESC' ? '<' : '>';
    qb.andWhere(
      `(${spec.column}, ${spec.tieBreakerColumn}) ${comparator} (:cursorVal::${spec.valueType}, :cursorTie::${spec.tieBreakerType})`,
      {
        cursorVal: decoded.v,
        cursorTie: decoded.id,
      },
    );
  }

  applyAllowlistedSort(qb, sort, allowlist, defaultSort, 'cursor', sqlDirection);

  if (spec.valueType === 'timestamptz') {
    qb.addSelect(
      `to_char(${spec.column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      CURSOR_TS_ALIAS,
    );
  }

  qb.limit(limit + 1);

  const { entities, raw } = await runWithStatementTimeout({
    timeoutMs,
    entityManager,
    work: () => qb.getRawAndEntities(),
  });

  const hasExtraRow = entities.length > limit;
  const slicedEntities = entities.slice(0, limit);
  const slicedRaw = raw.slice(0, limit) as Array<Record<string, unknown>>;

  if (isBackward) {
    slicedEntities.reverse();
    slicedRaw.reverse();
  }

  const hasNextPage = isBackward ? Boolean(before) : hasExtraRow;
  const hasPreviousPage = isBackward ? hasExtraRow : Boolean(after);

  const encodeAt = (index: number): string => {
    const entity = slicedEntities[index];
    const rawRow = slicedRaw[index];
    const v =
      spec.valueType === 'timestamptz'
        ? String(rawRow?.[CURSOR_TS_ALIAS] ?? '')
        : readEntityProperty(entity, spec.property);
    const id = readEntityProperty(entity, spec.tieBreakerProperty);
    return CursorCodec.encode({
      v,
      id,
      s: sortKey,
      d: direction, // Always client-requested direction, never flipped
    });
  };

  const nextCursor =
    hasNextPage && slicedEntities.length > 0
      ? encodeAt(slicedEntities.length - 1)
      : null;
  const previousCursor =
    hasPreviousPage && slicedEntities.length > 0 ? encodeAt(0) : null;

  return Paginated.cursor(slicedEntities, {
    limit,
    nextCursor,
    previousCursor,
    hasNextPage,
    hasPreviousPage,
  });
}
