import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { AppException } from '@common/exceptions/app.exception.js';
import type { SortDirection } from '@common/pagination/pagination.types.js';

export interface SortColumnSpec {
  property: string;
  column: string;
  cursorSafe: boolean;
  valueType: 'timestamptz' | 'integer' | 'text';
  tieBreakerProperty: string;
  tieBreakerColumn: string;
  tieBreakerType: 'uuid' | 'integer';
}

export type SortColumnMap = Readonly<Record<string, SortColumnSpec>>;

export type PaginationExecutionMode = 'limit-offset' | 'skip-take' | 'cursor';

export interface SortInput {
  sortBy?: string;
  sortOrder?: SortDirection;
}

export interface DefaultSortConfig {
  sortKey: string;
  direction: SortDirection;
}

export interface ResolvedSort {
  sortKey: string;
  direction: SortDirection;
  spec: SortColumnSpec;
}

export function resolveSortSpec(
  sort: SortInput,
  allowlist: SortColumnMap,
  defaultSort: DefaultSortConfig,
): ResolvedSort {
  const sortKey = sort.sortBy ?? defaultSort.sortKey;
  const direction = sort.sortOrder ?? defaultSort.direction;

  if (!Object.hasOwn(allowlist, sortKey)) {
    throw AppException.validationFailed([
      { field: 'sortBy', message: 'validation.sortBy.invalid' },
    ]);
  }

  return {
    sortKey,
    direction,
    spec: allowlist[sortKey],
  };
}

export function applyAllowlistedSort<TEntity extends ObjectLiteral>(
  qb: SelectQueryBuilder<TEntity>,
  sort: SortInput,
  allowlist: SortColumnMap,
  defaultSort: DefaultSortConfig,
  mode: PaginationExecutionMode,
  sqlDirectionOverride?: SortDirection,
): ResolvedSort {
  const resolved = resolveSortSpec(sort, allowlist, defaultSort);
  if (mode === 'cursor' && !resolved.spec.cursorSafe) {
    throw AppException.validationFailed([
      { field: 'sortBy', message: 'validation.sortBy.invalid' },
    ]);
  }

  const primary =
    mode === 'skip-take' ? resolved.spec.property : resolved.spec.column;
  const tieBreaker =
    mode === 'skip-take'
      ? resolved.spec.tieBreakerProperty
      : resolved.spec.tieBreakerColumn;
  const effectiveDirection = sqlDirectionOverride ?? resolved.direction;

  qb.orderBy(primary, effectiveDirection).addOrderBy(
    tieBreaker,
    effectiveDirection,
  );

  return resolved;
}
