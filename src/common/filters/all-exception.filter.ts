import { CustomI18nService } from '@common/i18n/custom-i18n.service.js';
import { I18nTranslations } from '@common/i18n/generated/i18n.generated.js';
import {
  ApiErrorResponse,
  ValidationErrorDetail,
} from '@common/types/error.model.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { FastifyReply, FastifyRequest } from 'fastify';
import { I18nContext } from 'nestjs-i18n';
import { I18nPath } from '@common/i18n/generated/i18n.generated.js';
import { VALIDATION_MESSAGE_KEY } from '@common/pipes/custom-validation.pipe.js';
import { RedisUnavailableError } from '@infrastructure/redis/redis.errors.js';

const ERROR_KEY_BY_STATUS: Partial<
  Record<number, keyof I18nTranslations['error']>
> = {
  [HttpStatus.BAD_REQUEST]: 'validationFailed',
  [HttpStatus.UNAUTHORIZED]: 'unauthorized',
  [HttpStatus.FORBIDDEN]: 'forbidden',
  [HttpStatus.NOT_FOUND]: 'notFound',
  [HttpStatus.CONFLICT]: 'conflict',
  [HttpStatus.TOO_MANY_REQUESTS]: 'tooManyRequests',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'serviceUnavailable',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'unprocessableEntity',
  [HttpStatus.NOT_IMPLEMENTED]: 'notImplemented',
  [HttpStatus.GATEWAY_TIMEOUT]: 'gatewayTimeout',
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'unsupportedMediaType',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'payloadTooLarge',
  [HttpStatus.BAD_GATEWAY]: 'badGateway',
  [HttpStatus.INTERNAL_SERVER_ERROR]: 'internalError',
};

interface ExceptionPayload {
  code?: unknown;
  issues?: unknown;
  message?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIssue(value: unknown): ValidationErrorDetail | undefined {
  if (!isRecord(value)) return undefined;

  return {
    field: typeof value.field === 'string' ? value.field : '',
    message: typeof value.message === 'string' ? value.message : '',
  };
}

function toErrorCode(
  code: unknown,
  key: keyof I18nTranslations['error'],
): string {
  if (typeof code === 'string' && code.length > 0) return code;
  return key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase();
}

@Catch()
export class AllExceptionFilter implements ExceptionFilter {
  constructor(
    private readonly httpAdapter: HttpAdapterHost,
    private readonly logger: AppLogger,
    private readonly i18n: CustomI18nService,
  ) {}

  async catch(exception: unknown, host: ArgumentsHost): Promise<void> {
    const mappedException =
      exception instanceof RedisUnavailableError
        ? AppException.serviceUnavailable()
        : exception;
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();
    const statusCode =
      mappedException instanceof HttpException
        ? mappedException.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    const exceptionResponse =
      mappedException instanceof HttpException
        ? mappedException.getResponse()
        : undefined;
    const retryAfterMs =
      mappedException instanceof AppException
        ? mappedException.retryAfterMs
        : undefined;
    const retryAfterSeconds =
      retryAfterMs === undefined
        ? undefined
        : Math.max(1, Math.ceil(retryAfterMs / 1000));
    if (retryAfterSeconds !== undefined) {
      response.header('Retry-After', String(retryAfterSeconds));
    }
    const payload: ExceptionPayload = isRecord(exceptionResponse)
      ? exceptionResponse
      : {};
    const i18nContext = I18nContext.current<I18nTranslations>(host);
    const messageKey =
      payload.code === ErrorCode.MAIL_SEND_FAILED
        ? 'mailSendFailed'
        : (ERROR_KEY_BY_STATUS[statusCode] ?? 'internalError');
    const appExceptionMessage =
      mappedException instanceof AppException
        ? mappedException.getPayload().message
        : undefined;
    const message = await this.i18n.t(
      appExceptionMessage ?? `error.${messageKey}`,
      {
        lang: i18nContext?.lang,
        ...(retryAfterSeconds !== undefined
          ? { args: { retryAfter: retryAfterSeconds } }
          : {}),
      },
    );

    const rawIssues = Array.isArray(payload.issues)
      ? payload.issues
      : Array.isArray(payload.message)
        ? payload.message
        : undefined;
    const issues = rawIssues
      ?.map((issue) =>
        typeof issue === 'string'
          ? { field: '', message: issue }
          : toIssue(issue),
      )
      .filter((issue): issue is ValidationErrorDetail => issue !== undefined);
    const requestId = request.requestId ?? String(request.id);
    const safePath = request.url.split('?', 1)[0];
    const errorResponse: ApiErrorResponse = {
      success: false,
      statusCode,
      errorCode: toErrorCode(payload.code, messageKey),
      message,
      ...(issues?.length
        ? {
            issues: await Promise.all(
              issues.map(async (issue) => {
                const issueKey = VALIDATION_MESSAGE_KEY.test(issue.message)
                  ? (issue.message as I18nPath)
                  : 'validation.invalid';
                const translated = await this.i18n.t(issueKey, {
                  lang: i18nContext?.lang,
                });
                return {
                  ...issue,
                  message:
                    translated === issueKey && issueKey !== 'validation.invalid'
                      ? await this.i18n.t('validation.invalid', {
                          lang: i18nContext?.lang,
                        })
                      : translated,
                };
              }),
            ),
          }
        : {}),
      timestamp: new Date().toISOString(),
      path: safePath,
      requestId,
    };

    if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        'Unhandled exception',
        exception instanceof Error ? exception.stack : undefined,
        { requestId, statusCode, path: safePath },
      );
    }
    this.httpAdapter.httpAdapter.reply(response, errorResponse, statusCode);
  }
}
