import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { CursorCodec, decodeCursor, encodeCursor } from './cursor.codec.js';
import { MAX_CURSOR_LENGTH } from './pagination.constants.js';

describe('CursorCodec', () => {
  const validPayload = {
    v: '2026-11-27T01:00:00.123456Z',
    id: '11111111-1111-4111-8111-111111111111',
    s: 'createdAt',
    d: 'DESC' as const,
  };

  it('round-trips a cursor payload preserving microsecond ISO timestamps', () => {
    const token = encodeCursor(validPayload);
    const decoded = decodeCursor(token, {
      sortKey: 'createdAt',
      direction: 'DESC',
      field: 'after',
    });

    expect(decoded).toEqual(validPayload);
    expect(decoded.v).toBe('2026-11-27T01:00:00.123456Z');
  });

  it('decodes a cursor produced from a before page using the client original direction', () => {
    // Client requested DESC, navigated backward with `before`, and receives a cursor with d='DESC'
    const tokenFromBeforePage = CursorCodec.encode({
      v: '2026-11-27T01:05:00.654321Z',
      id: '22222222-2222-4222-8222-222222222222',
      s: 'createdAt',
      d: 'DESC',
    });

    const decoded = CursorCodec.decode(tokenFromBeforePage, {
      sortKey: 'createdAt',
      direction: 'DESC',
      field: 'before',
    });

    expect(decoded.d).toBe('DESC');
  });

  it('rejects corrupted base64url tokens', () => {
    expect(() =>
      decodeCursor('not!valid*base64url', {
        sortKey: 'createdAt',
        direction: 'DESC',
        field: 'after',
      }),
    ).toThrow(AppException);
  });

  it('rejects invalid JSON inside base64url', () => {
    const badJsonToken = Buffer.from('{bad-json', 'utf8').toString('base64url');

    try {
      decodeCursor(badJsonToken, {
        sortKey: 'createdAt',
        direction: 'DESC',
        field: 'before',
      });
      expect.unreachable('Expected decodeCursor to throw');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).code).toBe(ErrorCode.VALIDATION_FAILED);
      expect((error as AppException).issues).toEqual([
        { field: 'before', message: 'validation.cursor.invalid' },
      ]);
    }
  });

  it('rejects payloads with missing or wrong-typed fields', () => {
    const wrongTypes = Buffer.from(
      JSON.stringify({ v: 123, id: '1', s: 'createdAt', d: 'DESC' }),
      'utf8',
    ).toString('base64url');

    expect(() =>
      decodeCursor(wrongTypes, {
        sortKey: 'createdAt',
        direction: 'DESC',
        field: 'after',
      }),
    ).toThrow(AppException);
  });

  it('rejects oversized cursor tokens exceeding MAX_CURSOR_LENGTH', () => {
    const oversized = 'a'.repeat(MAX_CURSOR_LENGTH + 1);

    expect(() =>
      decodeCursor(oversized, {
        sortKey: 'createdAt',
        direction: 'DESC',
        field: 'after',
      }),
    ).toThrow(AppException);
  });

  it('rejects when injected validateValue or validateId fails', () => {
    const token = encodeCursor(validPayload);

    expect(() =>
      decodeCursor(token, {
        sortKey: 'createdAt',
        direction: 'DESC',
        field: 'after',
        validateValue: () => false,
      }),
    ).toThrow(AppException);

    try {
      decodeCursor(token, {
        sortKey: 'createdAt',
        direction: 'DESC',
        field: 'before',
        validateId: () => false,
      });
      expect.unreachable('Expected decodeCursor to throw');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).issues).toEqual([
        { field: 'before', message: 'validation.cursor.invalid' },
      ]);
    }
  });

  it('rejects sort key mismatch (sortBy=A cursor reused with sortBy=B)', () => {
    const token = encodeCursor(validPayload);

    expect(() =>
      decodeCursor(token, {
        sortKey: 'id',
        direction: 'DESC',
        field: 'after',
      }),
    ).toThrow(AppException);
  });

  it('rejects direction mismatch', () => {
    const token = encodeCursor(validPayload);

    expect(() =>
      decodeCursor(token, {
        sortKey: 'createdAt',
        direction: 'ASC',
        field: 'after',
      }),
    ).toThrow(AppException);
  });
});
