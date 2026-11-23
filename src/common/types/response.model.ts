import type { I18nPath } from '@common/i18n/generated/i18n.generated.js';

export interface PaginationMeta {
page: number;
limit: number;
totalItems: number;
totalPages: number;
hasNext: boolean;
hasPrev: boolean;
}


export interface ApiSuccessResponse<T> {
success: true;
statusCode: number;
message: string;
data: T;
meta?: PaginationMeta;
timestamp: string;
path: string;
requestId: string;
}

export class ResponseMessageResult<T> {
  constructor(
    public readonly data: T,
    public readonly messageKey: I18nPath,
  ) {}
}

export class Paginated<T> {
  readonly meta: PaginationMeta;
  constructor(
    public readonly items: T[],
    meta: PaginationMeta,
  ) {
    this.meta = meta;
  }
  static of<T>(items: T[], page: number, limit: number, total: number): Paginated<T> {
    const totalPages = Math.max(1, Math.ceil(total / limit));
    return new Paginated<T>(items, {
      page,
      limit,
      totalItems: total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    });
  }
}
