import { AppException } from '@common/exceptions/app.exception.js';
import { MAX_CURSOR_LENGTH } from './pagination.constants.js';
import type { SortDirection } from './pagination.types.js';

export interface CursorPayload {
  v: string;
  id: string;
  s: string;
  d: SortDirection;
}

export interface CursorDecodeOptions {
  sortKey: string;
  direction: SortDirection;
  field: 'after' | 'before';
  validateValue?: (value: string) => boolean;
  validateId?: (id: string) => boolean;
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function invalidCursor(field: 'after' | 'before'): never {
  throw AppException.validationFailed([
    { field, message: 'validation.cursor.invalid' },
  ]);
}

export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursor(
  token: string,
  expected: CursorDecodeOptions,
): CursorPayload {
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > MAX_CURSOR_LENGTH ||
    !BASE64URL_PATTERN.test(token)
  ) {
    invalidCursor(expected.field);
  }

  let parsed: unknown;
  try {
    const json = Buffer.from(token, 'base64url').toString('utf8');
    parsed = JSON.parse(json);
  } catch {
    invalidCursor(expected.field);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    invalidCursor(expected.field);
  }

  const candidate = parsed as Record<string, unknown>;
  if (
    !isNonEmptyString(candidate.v) ||
    !isNonEmptyString(candidate.id) ||
    !isNonEmptyString(candidate.s) ||
    (candidate.d !== 'ASC' && candidate.d !== 'DESC')
  ) {
    invalidCursor(expected.field);
  }

  if (candidate.s !== expected.sortKey || candidate.d !== expected.direction) {
    invalidCursor(expected.field);
  }

  if (expected.validateValue && !expected.validateValue(candidate.v)) {
    invalidCursor(expected.field);
  }

  if (expected.validateId && !expected.validateId(candidate.id)) {
    invalidCursor(expected.field);
  }

  return {
    v: candidate.v,
    id: candidate.id,
    s: candidate.s,
    d: candidate.d,
  };
}

export const CursorCodec = {
  encode: encodeCursor,
  decode: decodeCursor,
} as const;
