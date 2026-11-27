import { HttpException, HttpStatus } from '@nestjs/common';
import { I18nPath } from '@common/i18n/generated/i18n.generated.js';
import { ErrorCode } from './error-code.enum.js';

export interface AppErrorIssue {
  field: string;
  message: string;
}

export interface AppErrorPayload {
  code: ErrorCode;
  message?: I18nPath;
  issues?: AppErrorIssue[];
  retryAfterMs?: number;
}

export class AppException extends HttpException {
  readonly code: ErrorCode;
  readonly issues?: AppErrorIssue[];
  readonly retryAfterMs?: number;

  constructor(
    code: ErrorCode,
    statusCode: HttpStatus = HttpStatus.INTERNAL_SERVER_ERROR,
    message?: I18nPath,
    issues?: AppErrorIssue[],
    options?: { retryAfterMs?: number },
  ) {
    const payload: AppErrorPayload = {
      code,
      ...(message ? { message } : {}),
      ...(issues ? { issues } : {}),
      ...(options?.retryAfterMs !== undefined ? { retryAfterMs: options.retryAfterMs } : {}),
    };
    super(payload, statusCode);
    this.code = code;
    this.issues = issues;
    this.retryAfterMs = options?.retryAfterMs;
  }

  static validationFailed(issues: AppErrorIssue[]): AppException {
    return new AppException(
      ErrorCode.VALIDATION_FAILED,
      HttpStatus.BAD_REQUEST,
      'error.validationFailed',
      issues,
    );
  }

  static badRequest(
    code: ErrorCode = ErrorCode.VALIDATION_FAILED,
    message: I18nPath = 'error.validationFailed',
  ): AppException {
    return new AppException(code, HttpStatus.BAD_REQUEST, message);
  }

  static unauthorized(
    code: ErrorCode = ErrorCode.AUTH_INVALID_CREDENTIALS,
    message: I18nPath = 'error.unauthorized',
  ): AppException {
    return new AppException(code, HttpStatus.UNAUTHORIZED, message);
  }

  static forbidden(
    code: ErrorCode = ErrorCode.AUTHZ_FORBIDDEN,
    message: I18nPath = 'error.forbidden',
  ): AppException {
    return new AppException(code, HttpStatus.FORBIDDEN, message);
  }

  static notFound(
    code: ErrorCode = ErrorCode.RESOURCE_NOT_FOUND,
    message: I18nPath = 'error.notFound',
  ): AppException {
    return new AppException(code, HttpStatus.NOT_FOUND, message);
  }

  static conflict(
    code: ErrorCode,
    message: I18nPath = 'error.conflict',
    retryAfterMs?: number,
  ): AppException {
    return new AppException(code, HttpStatus.CONFLICT, message, undefined, {
      retryAfterMs,
    });
  }

  static tooManyRequests(
    code: ErrorCode = ErrorCode.RATE_LIMITED,
    message: I18nPath = 'error.tooManyRequests',
    retryAfterMs?: number,
  ): AppException {
    return new AppException(code, HttpStatus.TOO_MANY_REQUESTS, message, undefined, {
      retryAfterMs,
    });
  }

  static serviceUnavailable(
    code: ErrorCode = ErrorCode.SERVICE_UNAVAILABLE,
    message: I18nPath = 'error.serviceUnavailable',
  ): AppException {
    return new AppException(code, HttpStatus.SERVICE_UNAVAILABLE, message);
  }

  static databaseTimeout(retryAfterMs?: number): AppException {
    return new AppException(
      ErrorCode.SERVICE_UNAVAILABLE,
      HttpStatus.SERVICE_UNAVAILABLE,
      'error.databaseTimeout',
      undefined,
      { retryAfterMs },
    );
  }

  static unprocessableEntity(
    code: ErrorCode,
    message: I18nPath = 'error.unprocessableEntity',
    issues?: AppErrorIssue[],
  ): AppException {
    return new AppException(code, HttpStatus.UNPROCESSABLE_ENTITY, message, issues);
  }

  static internalError(message: I18nPath = 'error.internalError'): AppException {
    return new AppException(
      ErrorCode.INTERNAL_ERROR,
      HttpStatus.INTERNAL_SERVER_ERROR,
      message,
    );
  }

  static mailSendFailed(message: I18nPath = 'error.mailSendFailed'): AppException {
    return new AppException(
      ErrorCode.MAIL_SEND_FAILED,
      HttpStatus.BAD_GATEWAY,
      message,
    );
  }

  getPayload(): AppErrorPayload {
    return this.getResponse() as AppErrorPayload;
  }
}