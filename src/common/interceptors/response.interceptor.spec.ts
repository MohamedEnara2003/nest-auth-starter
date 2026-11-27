import { type CallHandler, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { type CustomI18nService } from '@common/i18n/custom-i18n.service.js';
import { Paginated } from '@common/types/response.model.js';
import { ResponseInterceptor } from './response.interceptor.js';

describe('ResponseInterceptor (Paginated)', () => {
  const reflector = new Reflector();
  const i18n = {
    t: vi.fn(async (key: string) => key),
  } as unknown as CustomI18nService;
  const interceptor = new ResponseInterceptor(reflector, i18n);

  const createContext = () => {
    const status = vi.fn();
    const request = {
      method: 'GET',
      url: '/api/v1/admin/auth-audit?limit=2',
      requestId: 'req-uuid-1',
      id: 'fastify-1',
    };
    const handler = () => undefined;
    class DummyController {}

    const context = {
      getType: () => 'http',
      getHandler: () => handler,
      getClass: () => DummyController,
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({ status }),
      }),
    } as unknown as ExecutionContext;

    return { context, status };
  };

  it('unwraps Paginated.offset into data array + meta envelope', async () => {
    const { context, status } = createContext();
    const paginated = Paginated.offset([{ id: '1' }, { id: '2' }], 1, 2, 5).map(
      (item) => ({ id: item.id, mapped: true }),
    );
    const next: CallHandler = { handle: () => of(paginated) };

    const result = await lastValueFrom(interceptor.intercept(context, next));

    expect(status).toHaveBeenCalledWith(200);
    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        statusCode: 200,
        message: 'common.GET',
        data: [
          { id: '1', mapped: true },
          { id: '2', mapped: true },
        ],
        meta: {
          paginationType: 'offset',
          page: 1,
          limit: 2,
          totalItems: 5,
          totalPages: 3,
          hasNextPage: true,
          hasPreviousPage: false,
        },
        path: '/api/v1/admin/auth-audit?limit=2',
        requestId: 'req-uuid-1',
      }),
    );
  });

  it('unwraps Paginated.cursor into data array + cursor meta envelope', async () => {
    const { context } = createContext();
    const paginated = Paginated.cursor([{ id: '10' }], {
      limit: 20,
      nextCursor: 'next-tok',
      previousCursor: null,
      hasNextPage: true,
      hasPreviousPage: false,
    });
    const next: CallHandler = { handle: () => of(paginated) };

    const result = await lastValueFrom(interceptor.intercept(context, next));

    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        data: [{ id: '10' }],
        meta: {
          paginationType: 'cursor',
          limit: 20,
          nextCursor: 'next-tok',
          previousCursor: null,
          hasNextPage: true,
          hasPreviousPage: false,
        },
      }),
    );
  });
});
