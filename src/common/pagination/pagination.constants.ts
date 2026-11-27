export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
export const MAX_OFFSET = 10_000;

/**
 * Base64url-encoded `{ v, id, s, d }` JSON cursors are typically ~140–220 chars
 * (e.g. UTC microsecond ISO timestamp + UUIDv4 + sort key + direction).
 * 512 chars provides headroom for longer text/composite keys while bounding
 * query-parameter parsing and memory usage against oversized inputs.
 */
export const MAX_CURSOR_LENGTH = 512;
