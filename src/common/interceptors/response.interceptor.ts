import {
  ApiSuccessResponse,
  Paginated,
  ResponseMessageResult,
} from '@common/types/response.model.js';
import { CustomI18nService } from '@common/i18n/custom-i18n.service.js';
import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { FastifyReply, FastifyRequest } from 'fastify';
import { mergeMap, Observable } from 'rxjs';
import {
  RESPONSE_MESSAGE_KEY,
  ResponseMessageMeta,
  SKIP_RESPONSE_WRAP_KEY,
} from '@common/decorators/response-message.decorator.js';
import { I18nPath } from '@common/i18n/generated/i18n.generated.js';

const DEFAULT_KEY_BY_METHOD: Record<string, I18nPath> = {
  GET: 'common.GET',
  POST: 'common.POST',
  PUT: 'common.PUT',
  PATCH: 'common.PATCH',
  DELETE: 'common.DELETE',
};

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly i18n: CustomI18nService,
  ) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiSuccessResponse<unknown> | StreamableFile | undefined> {
    if (context.getType() !== 'http') return next.handle();

    const targets = [context.getHandler(), context.getClass()];

    if (this.reflector.getAllAndOverride<boolean>(SKIP_RESPONSE_WRAP_KEY, targets)) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();

    const messageMeta = this.reflector.getAllAndOverride<ResponseMessageMeta | undefined>(
      RESPONSE_MESSAGE_KEY,
      targets,
    );

    const statusCode =
      (Reflect.getMetadata(HTTP_CODE_METADATA, context.getHandler()) as number | undefined) ??
      (request.method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);

    const defaultMessageKey: I18nPath =
    messageMeta?.key ?? DEFAULT_KEY_BY_METHOD[request.method] ?? 'common.success';

    
    return next.handle().pipe(
      mergeMap(async (result: unknown) => {
        if (result instanceof StreamableFile) return result;

        const responseResult =
          result instanceof ResponseMessageResult ? result : null;
        const responseData = responseResult ? responseResult.data : result;
        const messageKey = responseResult?.messageKey ?? defaultMessageKey;
        reply.status(statusCode);
        if (statusCode === HttpStatus.NO_CONTENT) return undefined;

        const paginationMeta =
          responseData instanceof Paginated ? responseData.meta : undefined;
        const responseBody =
          responseData instanceof Paginated
            ? responseData.items
            : (responseData ?? null);

        return {
          success: true as const,
          statusCode,
          message: await this.i18n.t(messageKey, messageMeta?.args),
          data: responseBody as unknown,
          ...(paginationMeta ? { meta: paginationMeta } : {}),
          timestamp: new Date().toISOString(),
          path: request.url,
          requestId: request.requestId ?? String(request.id),
        };
      }),
    );
  }
}