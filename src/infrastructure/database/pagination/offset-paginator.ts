import type { EntityManager, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { AppException } from '@common/exceptions/app.exception.js';
import { MAX_OFFSET } from '@common/pagination/pagination.constants.js';
import { Paginated } from '@common/pagination/pagination.types.js';
import { runWithStatementTimeout } from './db-timeout.util.js';
import {
  applyAllowlistedSort,
  type DefaultSortConfig,
  type SortColumnMap,
  type SortInput,
} from './pagination-sort.helper.js';

export interface OffsetPaginateOptions {
  page: number;
  limit: number;
  sort?: SortInput;
  allowlist: SortColumnMap;
  defaultSort: DefaultSortConfig;
  mode?: 'limit-offset' | 'skip-take';
  timeoutMs?: number;
  entityManager?: EntityManager;
}

export async function paginateOffset<TEntity extends ObjectLiteral>(
  qb: SelectQueryBuilder<TEntity>,
  options: OffsetPaginateOptions,
): Promise<Paginated<TEntity>> {
  const {
    page,
    limit,
    sort = {},
    allowlist,
    defaultSort,
    mode = 'limit-offset',
    timeoutMs,
    entityManager,
  } = options;

  if (page * limit > MAX_OFFSET) {
    throw AppException.validationFailed([
      { field: 'page', message: 'validation.page.invalid' },
    ]);
  }

  applyAllowlistedSort(qb, sort, allowlist, defaultSort, mode);

  const offset = (page - 1) * limit;
  if (mode === 'skip-take') {
    qb.skip(offset).take(limit);
  } else {
    qb.offset(offset).limit(limit);
  }

  const [items, totalItems] = await runWithStatementTimeout({
    timeoutMs,
    entityManager,
    work: () => qb.getManyAndCount(),
  });

  return Paginated.offset(items, page, limit, totalItems);
}
