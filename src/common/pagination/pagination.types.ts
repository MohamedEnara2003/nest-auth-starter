export type SortDirection = 'ASC' | 'DESC';

export interface OffsetPaginationMeta {
  paginationType: 'offset';
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface CursorPaginationMeta {
  paginationType: 'cursor';
  limit: number;
  nextCursor: string | null;
  previousCursor: string | null;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export type PaginationMeta = OffsetPaginationMeta | CursorPaginationMeta;

export class Paginated<T> {
  constructor(
    public readonly items: T[],
    public readonly meta: PaginationMeta,
  ) {}

  map<U>(mapper: (item: T) => U): Paginated<U> {
    return new Paginated<U>(this.items.map(mapper), this.meta);
  }

  static offset<T>(
    items: T[],
    page: number,
    limit: number,
    totalItems: number,
  ): Paginated<T> {
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
    return new Paginated<T>(items, {
      paginationType: 'offset',
      page,
      limit,
      totalItems,
      totalPages,
      hasNextPage: page < totalPages,
      hasPreviousPage: page > 1 && totalPages > 0,
    });
  }

  static cursor<T>(
    items: T[],
    params: Omit<CursorPaginationMeta, 'paginationType'>,
  ): Paginated<T> {
    return new Paginated<T>(items, {
      paginationType: 'cursor',
      ...params,
    });
  }
}
