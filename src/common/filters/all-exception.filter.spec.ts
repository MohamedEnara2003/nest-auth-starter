import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { AllExceptionFilter } from '@common/filters/all-exception.filter.js';
import { CustomI18nService } from '@common/i18n/custom-i18n.service.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { ArgumentsHost, HttpException, HttpStatus } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { FastifyReply, FastifyRequest } from 'fastify';

describe('AllExceptionFilter', () => {
  const reply = vi.fn();
  const setHeader = vi.fn();
  const response = { header: setHeader } as unknown as FastifyReply;
  const logger = { error: vi.fn() };
  const translations: Record<string, string> = {
    'error.unauthorized': 'Authentication is required.',
    'error.validationFailed': 'Validation failed.',
    'error.internalError': 'An unexpected error occurred.',
    'validation.invalid': 'The provided value is invalid.',
    'validation.email.invalid': 'Email address is invalid.',
    'validation.cursor.exclusive': 'Provide either after or before cursor, not both.',
    'error.databaseTimeout': 'The database query timed out. Please try again shortly.',
  };
  const i18n = {
    t: vi.fn(async (key: string) => translations[key] ?? key),
  };
  const filter = new AllExceptionFilter(
    { httpAdapter: { reply } } as unknown as HttpAdapterHost,
    logger as unknown as AppLogger,
    i18n as unknown as CustomI18nService,
  );
  const host = {
    getType: () => 'http',
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ id: 'request-123', url: '/test' }) as FastifyRequest,
    }),
  } as ArgumentsHost;

  beforeEach(() => {
    reply.mockClear();
    setHeader.mockClear();
    logger.error.mockClear();
    i18n.t.mockClear();
  });

  it.each([
    [HttpStatus.BAD_REQUEST, 'validationFailed'],
    [HttpStatus.UNAUTHORIZED, 'unauthorized'],
    [HttpStatus.FORBIDDEN, 'forbidden'],
    [HttpStatus.NOT_FOUND, 'notFound'],
    [HttpStatus.CONFLICT, 'conflict'],
    [HttpStatus.TOO_MANY_REQUESTS, 'tooManyRequests'],
    [HttpStatus.SERVICE_UNAVAILABLE, 'serviceUnavailable'],
    [HttpStatus.UNPROCESSABLE_ENTITY, 'unprocessableEntity'],
    [HttpStatus.NOT_IMPLEMENTED, 'notImplemented'],
    [HttpStatus.GATEWAY_TIMEOUT, 'gatewayTimeout'],
    [HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'unsupportedMediaType'],
    [HttpStatus.PAYLOAD_TOO_LARGE, 'payloadTooLarge'],
    [HttpStatus.BAD_GATEWAY, 'badGateway'],
    [HttpStatus.INTERNAL_SERVER_ERROR, 'internalError'],
  ])('translates status %s with error.%s', async (status, key) => {
    await filter.catch(new HttpException('raw message', status), host);

    expect(i18n.t.mock.calls[0]?.[0]).toBe(`error.${key}`);
  });

  it('returns the localized message for a built-in HTTP exception', async () => {
    await filter.catch(
      new HttpException('raw message', HttpStatus.UNAUTHORIZED),
      host,
    );

    expect(reply).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        success: false,
        statusCode: HttpStatus.UNAUTHORIZED,
        errorCode: 'UNAUTHORIZED',
        message: 'Authentication is required.',
        path: '/test',
        requestId: 'request-123',
      }),
      HttpStatus.UNAUTHORIZED,
    );
  });

  it('uses the dedicated mail-send translation', async () => {
    await filter.catch(AppException.mailSendFailed(), host);

    expect(i18n.t.mock.calls[0]?.[0]).toBe('error.mailSendFailed');
  });

  it('converts retry milliseconds to Retry-After seconds at the HTTP boundary', async () => {
    const exception = AppException.tooManyRequests(
      ErrorCode.RATE_LIMITED,
      'error.otp.cooldown',
      12_000,
    );

    await filter.catch(exception, host);

    expect(setHeader).toHaveBeenCalledWith('Retry-After', '12');
    expect(i18n.t).toHaveBeenCalledWith(
      'error.otp.cooldown',
      expect.objectContaining({ args: { retryAfter: 12 } }),
    );
  });

  it('uses the conflict retry delay and never emits a zero-second header', async () => {
    await filter.catch(
      AppException.conflict(ErrorCode.RESOURCE_NOT_FOUND, 'error.conflict', 0),
      host,
    );
    expect(setHeader).toHaveBeenCalledWith('Retry-After', '1');

    setHeader.mockClear();
    i18n.t.mockClear();
    await filter.catch(
      AppException.tooManyRequests(
        ErrorCode.RATE_LIMITED,
        'error.otp.cooldown',
        0,
      ),
      host,
    );

    expect(setHeader).toHaveBeenCalledWith('Retry-After', '1');
    expect(i18n.t).toHaveBeenCalledWith(
      'error.otp.cooldown',
      expect.objectContaining({ args: { retryAfter: 1 } }),
    );
  });

  it('translates a supplied AppException message key', async () => {
    await filter.catch(
      AppException.unauthorized(
        ErrorCode.AUTH_INVALID_CREDENTIALS,
        'error.internalError',
      ),
      host,
    );

    expect(reply).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ message: 'An unexpected error occurred.' }),
      HttpStatus.UNAUTHORIZED,
    );
    expect(i18n.t.mock.calls[0]?.[0]).toBe('error.internalError');
  });

  it('translates an AppException default message key', async () => {
    await filter.catch(AppException.unauthorized(), host);

    expect(reply).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ message: 'Authentication is required.' }),
      HttpStatus.UNAUTHORIZED,
    );
    expect(i18n.t.mock.calls[0]?.[0]).toBe('error.unauthorized');
  });

  it.each([
    [
      'validationFailed',
      AppException.validationFailed([]),
      'error.validationFailed',
    ],
    ['badRequest', AppException.badRequest(), 'error.validationFailed'],
    ['unauthorized', AppException.unauthorized(), 'error.unauthorized'],
    ['forbidden', AppException.forbidden(), 'error.forbidden'],
    ['notFound', AppException.notFound(), 'error.notFound'],
    [
      'conflict',
      AppException.conflict(ErrorCode.RESOURCE_NOT_FOUND),
      'error.conflict',
    ],
    [
      'tooManyRequests',
      AppException.tooManyRequests(),
      'error.tooManyRequests',
    ],
    [
      'serviceUnavailable',
      AppException.serviceUnavailable(),
      'error.serviceUnavailable',
    ],
    [
      'unprocessableEntity',
      AppException.unprocessableEntity(ErrorCode.VALIDATION_FAILED),
      'error.unprocessableEntity',
    ],
    ['internalError', AppException.internalError(), 'error.internalError'],
    ['mailSendFailed', AppException.mailSendFailed(), 'error.mailSendFailed'],
  ])(
    'initializes %s with its error.json message key',
    (_method, exception, key) => {
      expect(exception.getPayload().message).toBe(key);
    },
  );

  it('localizes validation issue messages', async () => {
    const exception = AppException.validationFailed([
      { field: 'email', message: 'validation.email.invalid' },
    ]);

    await filter.catch(exception, host);

    expect(i18n.t.mock.calls).toContainEqual([
      'validation.email.invalid',
      expect.any(Object),
    ]);
    expect(reply).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        message: 'Validation failed.',
        issues: [
          {
            field: 'email',
            message: 'Email address is invalid.',
          },
        ],
      }),
      HttpStatus.BAD_REQUEST,
    );
  });

  it('omits issue codes and uses the fallback translation for raw messages', async () => {
    await filter.catch(
      new HttpException(
        { issues: ['raw validation message'] },
        HttpStatus.BAD_REQUEST,
      ),
      host,
    );

    expect(reply).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        issues: [{ field: '', message: 'The provided value is invalid.' }],
      }),
      HttpStatus.BAD_REQUEST,
    );
  });

  it('hides unknown exception details and logs server errors', async () => {
    await filter.catch(new Error('private implementation detail'), host);

    expect(reply).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        errorCode: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred.',
      }),
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    expect(logger.error).toHaveBeenCalledWith(
      'Unhandled exception',
      expect.any(String),
      expect.objectContaining({ requestId: 'request-123' }),
    );
  });

  it('strips query strings from logged and returned paths on OAuth callback errors', async () => {
    const queryHost = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({
          id: 'request-oauth',
          url: '/api/v1/auth/oauth/google/callback?code=secret-code&state=secret-state',
        }),
        getResponse: () => ({ header: vi.fn() }),
      }),
    } as never;

    await filter.catch(new Error('upstream failure'), queryHost);

    expect(reply).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        path: '/api/v1/auth/oauth/google/callback',
      }),
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    expect(logger.error).toHaveBeenCalledWith(
      'Unhandled exception',
      expect.any(String),
      expect.objectContaining({
        requestId: 'request-oauth',
        path: '/api/v1/auth/oauth/google/callback',
      }),
    );
  });

  it('translates multi-segment validation.cursor.exclusive keys instead of falling back to validation.invalid', async () => {
    await filter.catch(
      AppException.validationFailed([
        { field: 'before', message: 'validation.cursor.exclusive' },
      ]),
      host,
    );

    expect(reply).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        statusCode: HttpStatus.BAD_REQUEST,
        errorCode: ErrorCode.VALIDATION_FAILED,
        issues: [
          {
            field: 'before',
            message: 'Provide either after or before cursor, not both.',
          },
        ],
      }),
      HttpStatus.BAD_REQUEST,
    );
  });

  it('maps AppException.databaseTimeout with retryAfterMs to 503 + Retry-After', async () => {
    await filter.catch(AppException.databaseTimeout(5000), host);

    expect(setHeader).toHaveBeenCalledWith('Retry-After', '5');
    expect(reply).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        errorCode: ErrorCode.SERVICE_UNAVAILABLE,
        message: 'The database query timed out. Please try again shortly.',
      }),
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  });
});
