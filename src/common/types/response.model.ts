import type { I18nPath } from '@common/i18n/generated/i18n.generated.js';
import type { PaginationMeta } from '@common/pagination/pagination.types.js';

export {
  Paginated,
  type PaginationMeta,
} from '@common/pagination/pagination.types.js';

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
