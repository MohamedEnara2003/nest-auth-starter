// src/common/interceptors/request-id.interceptor.ts
import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import { Observable } from 'rxjs';

@Injectable()
export class RequestIdInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const ctx = context.switchToHttp();
    const request = ctx.getRequest<FastifyRequest>();
    const reply = ctx.getResponse<FastifyReply>();

    // Reuse the server-generated requestId installed by installRequestContextHook;
    // never trust a client-supplied X-Request-Id header as authoritative.
    const requestId = request.requestId ?? randomUUID();

    request.requestId = requestId;
    reply.header('X-Request-Id', requestId);

    return next.handle();
  }
}