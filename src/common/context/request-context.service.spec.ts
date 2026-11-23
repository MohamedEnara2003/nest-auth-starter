import fastifyCookie from '@fastify/cookie';
import {
  Body,
  CanActivate,
  Catch,
  Controller,
  ExceptionFilter,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ClsModule, ClsService } from 'nestjs-cls';
import { AsyncLocalStorage } from 'node:async_hooks';
import { lastValueFrom, of } from 'rxjs';
import { RequestIdInterceptor } from '../interceptors/request-id.interceptor.js';
import {
  extractValidClientUuid,
  installRequestContextHook,
} from '../http/request-context.hook.js';
import { RequestContextService } from './request-context.service.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('RequestContextService & installRequestContextHook', () => {
  it('returns undefined/false outside an active CLS context', () => {
    const cls = new ClsService(new AsyncLocalStorage());
    const service = new RequestContextService(cls);

    expect(service.get()).toBeUndefined();
    expect(service.getRequestId()).toBeUndefined();
    expect(service.getClientRequestId()).toBeUndefined();
    expect(service.isInTransaction()).toBe(false);
  });

  it('propagates request context and isolates runInTransactionScope across sibling promises', async () => {
    const cls = new ClsService(new AsyncLocalStorage());
    const service = new RequestContextService(cls);

    await service.runWithContext(
      {
        requestId: '11111111-1111-4111-8111-111111111111',
        clientRequestId: '22222222-2222-4222-8222-222222222222',
        ipAddress: '203.0.113.10',
        userAgent: 'TestAgent/1.0',
        deviceId: 'device-1234',
      },
      async () => {
        expect(service.getRequestId()).toBe(
          '11111111-1111-4111-8111-111111111111',
        );
        expect(service.getClientRequestId()).toBe(
          '22222222-2222-4222-8222-222222222222',
        );
        expect(service.isInTransaction()).toBe(false);

        const [inTxFlag, siblingFlag] = await Promise.all([
          service.runInTransactionScope(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            cls.set('txOnlyKey', 'secret');
            expect(service.get()?.inTransaction).toBe(true);
            return service.isInTransaction();
          }),
          (async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return service.isInTransaction();
          })(),
        ]);

        expect(inTxFlag).toBe(true);
        expect(siblingFlag).toBe(false);
        expect(service.isInTransaction()).toBe(false);
        expect(service.get()?.inTransaction).toBeUndefined();
        expect(cls.get('txOnlyKey')).toBeUndefined();
      },
    );
  });

  it('validates client UUID headers cleanly', () => {
    const valid = '33333333-3333-4333-8333-333333333333';
    expect(extractValidClientUuid(valid)).toBe(valid);
    expect(extractValidClientUuid([` ${valid} `, 'ignored'])).toBe(valid);
    expect(extractValidClientUuid('not-a-uuid')).toBeNull();
    expect(extractValidClientUuid(undefined)).toBeNull();
  });

  it('RequestIdInterceptor reuses hook requestId and never trusts client x-request-id standalone', async () => {
    const interceptor = new RequestIdInterceptor();
    const clientUuid = '44444444-4444-4444-8444-444444444444';
    const serverUuid = '55555555-5555-4555-8555-555555555555';

    const replyHeaders: Record<string, string> = {};
    const makeCtx = (req: Partial<FastifyRequest>) =>
      ({
        switchToHttp: () => ({
          getRequest: () => req,
          getResponse: () => ({
            header: (name: string, val: string) => {
              replyHeaders[name] = val;
            },
          }),
        }),
      }) as unknown as ExecutionContext;

    // 1. Reuses server-generated requestId from hook
    const hookReq: Partial<FastifyRequest> = {
      requestId: serverUuid,
      headers: { 'x-request-id': clientUuid },
    };
    await lastValueFrom(
      interceptor.intercept(makeCtx(hookReq), { handle: () => of('ok') }),
    );
    expect(hookReq.requestId).toBe(serverUuid);
    expect(replyHeaders['X-Request-Id']).toBe(serverUuid);

    // 2. Standalone (no hook): generates fresh server UUID, ignores client UUID
    const standaloneReq: Partial<FastifyRequest> = {
      headers: { 'x-request-id': clientUuid },
    };
    await lastValueFrom(
      interceptor.intercept(makeCtx(standaloneReq), { handle: () => of('ok') }),
    );
    expect(standaloneReq.requestId).toMatch(UUID_PATTERN);
    expect(standaloneReq.requestId).not.toBe(clientUuid);
    expect(replyHeaders['X-Request-Id']).toBe(standaloneReq.requestId);
  });

  describe('Fastify onRequest CLS propagation across guard, await, handler, and filter', () => {
    const captured = {
      guardRequestId: undefined as string | undefined,
      guardDeviceId: undefined as string | null | undefined,
      filterRequestId: undefined as string | undefined,
      filterClientRequestId: undefined as string | null | undefined,
    };

    @Injectable()
    class AsyncContextGuard implements CanActivate {
      constructor(private readonly requestContext: RequestContextService) {}

      async canActivate(): Promise<boolean> {
        await new Promise((resolve) => setTimeout(resolve, 5));
        captured.guardRequestId = this.requestContext.getRequestId();
        captured.guardDeviceId = this.requestContext.get()?.deviceId;
        return true;
      }
    }

    @Catch()
    class ProbeExceptionFilter implements ExceptionFilter {
      constructor(private readonly requestContext: RequestContextService) {}

      catch(exception: unknown, host: import('@nestjs/common').ArgumentsHost) {
        const ctx = host.switchToHttp();
        const request = ctx.getRequest<FastifyRequest>();
        const reply = ctx.getResponse<FastifyReply>();
        captured.filterRequestId = this.requestContext.getRequestId();
        captured.filterClientRequestId =
          this.requestContext.getClientRequestId();
        const status =
          exception instanceof HttpException
            ? exception.getStatus()
            : HttpStatus.INTERNAL_SERVER_ERROR;
        reply.status(status).send({
          requestId: request.requestId,
          clsRequestId: this.requestContext.getRequestId(),
          clientRequestId: this.requestContext.getClientRequestId(),
        });
      }
    }

    @Controller('probe')
    @UseGuards(AsyncContextGuard)
    @UseFilters(ProbeExceptionFilter)
    class ProbeController {
      constructor(private readonly requestContext: RequestContextService) {}

      @Post('ok')
      async ok(@Body() body: { ping: string }) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return {
          ping: body.ping,
          context: this.requestContext.get(),
        };
      }

      @Post('fail')
      async fail() {
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new HttpException('boom', HttpStatus.BAD_REQUEST);
      }
    }

    let app: NestFastifyApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ClsModule.forRoot({
            global: true,
            middleware: { mount: false },
            guard: { mount: false },
            interceptor: { mount: false },
          }),
        ],
        controllers: [ProbeController],
        providers: [
          RequestContextService,
          AsyncContextGuard,
          ProbeExceptionFilter,
        ],
      }).compile();

      app = moduleRef.createNestApplication<NestFastifyApplication>(
        new FastifyAdapter(),
      );
      await app.register(fastifyCookie, {
        secret: 'test-cookie-secret-0123456789-0123456789',
      });
      installRequestContextHook(
        app.getHttpAdapter().getInstance() as FastifyInstance,
        app.get(RequestContextService),
      );
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
    });

    afterAll(async () => {
      await app.close();
    });

    it('propagates server-generated requestId and cookie deviceId across POST + await + guard + handler without trusting client X-Request-Id', async () => {
      const spoofedClientUuid = '66666666-6666-4666-8666-666666666666';
      const response = await app.inject({
        method: 'POST',
        url: '/probe/ok',
        headers: {
          'content-type': 'application/json',
          'x-request-id': spoofedClientUuid,
          'user-agent': 'VitestFastify/1.0',
          cookie: 'deviceId=device_cookie_1234',
        },
        payload: { ping: 'pong' },
      });

      expect(response.statusCode).toBe(201);
      const headerRequestId = response.headers['x-request-id'];
      expect(headerRequestId).toMatch(UUID_PATTERN);
      expect(headerRequestId).not.toBe(spoofedClientUuid);

      const body = response.json<{
        ping: string;
        context: {
          requestId: string;
          clientRequestId: string | null;
          deviceId: string | null;
          userAgent: string | null;
          ipAddress: string | null;
        };
      }>();

      expect(body.ping).toBe('pong');
      expect(body.context.requestId).toBe(headerRequestId);
      expect(body.context.clientRequestId).toBe(spoofedClientUuid);
      expect(body.context.deviceId).toBe('device_cookie_1234');
      expect(body.context.userAgent).toBe('VitestFastify/1.0');
      expect(captured.guardRequestId).toBe(headerRequestId);
      expect(captured.guardDeviceId).toBe('device_cookie_1234');
    });

    it('preserves CLS requestId and clientRequestId inside exception filters', async () => {
      const spoofedClientUuid = '77777777-7777-4777-8777-777777777777';
      const response = await app.inject({
        method: 'POST',
        url: '/probe/fail',
        headers: {
          'content-type': 'application/json',
          'x-request-id': spoofedClientUuid,
        },
        payload: {},
      });

      expect(response.statusCode).toBe(400);
      const headerRequestId = response.headers['x-request-id'];
      expect(headerRequestId).toMatch(UUID_PATTERN);
      expect(headerRequestId).not.toBe(spoofedClientUuid);

      const body = response.json<{
        requestId: string;
        clsRequestId: string;
        clientRequestId: string;
      }>();
      expect(body.requestId).toBe(headerRequestId);
      expect(body.clsRequestId).toBe(headerRequestId);
      expect(body.clientRequestId).toBe(spoofedClientUuid);
      expect(captured.filterRequestId).toBe(headerRequestId);
      expect(captured.filterClientRequestId).toBe(spoofedClientUuid);
    });
  });
});
