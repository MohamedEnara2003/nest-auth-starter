import { type ArgumentMetadata } from '@nestjs/common';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { CustomValidationPipe } from '@common/pipes/custom-validation.pipe.js';
import { CursorPaginationQueryDto } from './cursor-pagination-query.dto.js';
import { OffsetPaginationQueryDto } from './offset-pagination-query.dto.js';
import { SortQueryDto } from './sort-query.dto.js';

describe('Pagination & Sort Query DTOs (via CustomValidationPipe)', () => {
  const pipe = new CustomValidationPipe();

  const validateQuery = async <T>(
    metatype: new () => T,
    value: Record<string, unknown>,
  ): Promise<T> => {
    const metadata: ArgumentMetadata = {
      type: 'query',
      metatype,
      data: undefined,
    };
    return (await pipe.transform(value, metadata)) as T;
  };

  it('applies defaults for OffsetPaginationQueryDto and accepts valid values', async () => {
    const defaults = await validateQuery(OffsetPaginationQueryDto, {});
    expect(defaults.page).toBe(1);
    expect(defaults.limit).toBe(20);

    const parsed = await validateQuery(OffsetPaginationQueryDto, {
      page: '3',
      limit: '50',
    });
    expect(parsed.page).toBe(3);
    expect(parsed.limit).toBe(50);
  });

  it.each([
    [{ page: '0' }, 'page'],
    [{ page: '-1' }, 'page'],
    [{ page: '1.5' }, 'page'],
    [{ page: 'abc' }, 'page'],
    [{ limit: '0' }, 'limit'],
    [{ limit: '101' }, 'limit'],
    [{ limit: '2.5' }, 'limit'],
  ])('rejects invalid offset query %o', async (payload, expectedField) => {
    await expect(
      validateQuery(OffsetPaginationQueryDto, payload),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).code).toBe(ErrorCode.VALIDATION_FAILED);
      expect((error as AppException).issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: expectedField }),
        ]),
      );
      return true;
    });
  });

  it('rejects extra unknown query parameters (forbidNonWhitelisted)', async () => {
    await expect(
      validateQuery(OffsetPaginationQueryDto, { page: '1', unknownParam: 'x' }),
    ).rejects.toBeInstanceOf(AppException);
  });

  it('validates CursorPaginationQueryDto and rejects after + before together with validation.cursor.exclusive', async () => {
    const validAfter = await validateQuery(CursorPaginationQueryDto, {
      limit: '25',
      after: 'abc123',
    });
    expect(validAfter.limit).toBe(25);
    expect(validAfter.after).toBe('abc123');
    expect(validAfter.before).toBeUndefined();

    await expect(
      validateQuery(CursorPaginationQueryDto, {
        after: 'abc123',
        before: 'def456',
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).issues).toEqual([
        { field: 'before', message: 'validation.cursor.exclusive' },
      ]);
      return true;
    });
  });

  it('validates SortQueryDto without imposing a DTO-level sortOrder default', async () => {
    const empty = await validateQuery(SortQueryDto, {});
    expect(empty.sortBy).toBeUndefined();
    expect(empty.sortOrder).toBeUndefined();

    const valid = await validateQuery(SortQueryDto, {
      sortBy: 'createdAt',
      sortOrder: 'ASC',
    });
    expect(valid.sortBy).toBe('createdAt');
    expect(valid.sortOrder).toBe('ASC');

    await expect(
      validateQuery(SortQueryDto, { sortOrder: 'INVALID' }),
    ).rejects.toBeInstanceOf(AppException);
  });
});
