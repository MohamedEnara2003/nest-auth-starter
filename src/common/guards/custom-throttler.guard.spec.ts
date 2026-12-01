import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { CustomThrottlerGuard } from '@common/guards/custom-throttler.guard.js';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ThrottlerLimitDetail,
  ThrottlerStorage,
  seconds,
} from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

class TestableCustomThrottlerGuard extends CustomThrottlerGuard {
  track(request: FastifyRequest): Promise<string> {
    return this.getTracker(request);
  }

  reject(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    return this.throwThrottlingException(context, detail);
  }
}

function createInMemoryStorage(): ThrottlerStorage {
  const hitsByKey = new Map<string, number>();
  return {
    increment: async (
      key: string,
      ttl: number,
      limit: number,
      blockDuration: number,
    ): Promise<ThrottlerStorageRecord> => {
      const totalHits = (hitsByKey.get(key) ?? 0) + 1;
      hitsByKey.set(key, totalHits);
      const isBlocked = totalHits > limit;
      return {
        totalHits,
        timeToExpire: Math.ceil(ttl / 1000),
        isBlocked,
        timeToBlockExpire: isBlocked ? Math.ceil(blockDuration / 1000) : 0,
      };
    },
  };
}

function createHttpContext(
  request: FastifyRequest,
  reply: FastifyReply,
): ExecutionContext {
  class DummyController {}
  const dummyHandler = () => undefined;
  return {
    getClass: () => DummyController,
    getHandler: () => dummyHandler,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => reply,
      getNext: () => undefined,
    }),
    getType: () => 'http',
    getArgs: () => [request, reply],
    getArgByIndex: (index: number) => [request, reply][index],
    switchToRpc: () => ({}) as never,
    switchToWs: () => ({}) as never,
  } as unknown as ExecutionContext;
}

describe('CustomThrottlerGuard', () => {
  const guard = new TestableCustomThrottlerGuard(
    { throttlers: [] },
    {} as ThrottlerStorage,
    new Reflector(),
  );

  it('tracks authenticated requests by user ID', async () => {
    const request = {
      ip: '192.0.2.1',
      headers: {},
      user: { userId: 'user-123', sessionId: 'session-123' },
    } as unknown as FastifyRequest;

    await expect(guard.track(request)).resolves.toBe('user:user-123');
  });

  it('tracks guests strictly by normalized IP, ignoring X-Device-Id, deviceId cookie, and User-Agent', async () => {
    const reqA = {
      ip: '203.0.113.8',
      headers: {
        'x-device-id': 'device-alpha-1234',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      },
      cookies: { deviceId: 'cookie-device-1111' },
    } as unknown as FastifyRequest;

    const reqB = {
      ip: '203.0.113.8',
      headers: {
        'x-device-id': 'device-bravo-9999',
        'user-agent': 'curl/8.7.1',
      },
      cookies: { deviceId: 'cookie-device-2222' },
    } as unknown as FastifyRequest;

    const trackerA = await guard.track(reqA);
    const trackerB = await guard.track(reqB);

    expect(trackerA).toBe('guest:203.0.113.8');
    expect(trackerB).toBe('guest:203.0.113.8');
  });

  it('normalizes IPv6 guest addresses into a single /64 subnet bucket', async () => {
    const req1 = {
      ip: '2001:db8:abcd:0012::1',
      headers: { 'user-agent': 'Agent/1.0' },
    } as unknown as FastifyRequest;
    const req2 = {
      ip: '2001:db8:abcd:0012:ffff:1234:5678:9abc',
      headers: { 'user-agent': 'Agent/2.0', 'x-device-id': 'spoofed-12345678' },
    } as unknown as FastifyRequest;

    const tracker1 = await guard.track(req1);
    const tracker2 = await guard.track(req2);

    expect(tracker1).toBe('guest:2001:db8:abcd:12::/64');
    expect(tracker2).toBe(tracker1);
  });

  it('returns 429 RATE_LIMITED on the 16th request within 10s from one IP even with 16 distinct X-Device-Id and User-Agent headers', async () => {
    const shortGuard = new TestableCustomThrottlerGuard(
      {
        throttlers: [
          {
            name: 'short',
            ttl: seconds(10),
            limit: 15,
            blockDuration: seconds(30),
          },
        ],
      },
      createInMemoryStorage(),
      new Reflector(),
    );
    await shortGuard.onModuleInit();

    const reply = {
      header: vi.fn().mockReturnThis(),
    } as unknown as FastifyReply;

    for (let i = 1; i <= 15; i++) {
      const req = {
        ip: '198.51.100.42',
        headers: {
          'x-device-id': `device-spoof-${String(i).padStart(4, '0')}`,
          'user-agent': `CustomBot/${i}.0 (Platform-${i})`,
        },
        cookies: { deviceId: `cookie-spoof-${String(i).padStart(4, '0')}` },
      } as unknown as FastifyRequest;

      await expect(
        shortGuard.canActivate(createHttpContext(req, reply)),
      ).resolves.toBe(true);
    }

    const sixteenthReq = {
      ip: '198.51.100.42',
      headers: {
        'x-device-id': 'device-spoof-0016',
        'user-agent': 'CustomBot/16.0 (Platform-16)',
      },
      cookies: { deviceId: 'cookie-spoof-0016' },
    } as unknown as FastifyRequest;

    await expect(
      shortGuard.canActivate(createHttpContext(sixteenthReq, reply)),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(AppException);
      expect((err as AppException).getStatus()).toBe(429);
      expect((err as AppException).code).toBe(ErrorCode.RATE_LIMITED);
      return true;
    });
  });

  it('throws the standard rate-limit AppException', async () => {
    const detail: ThrottlerLimitDetail = {
      limit: 3,
      ttl: 10_000,
      key: 'key',
      tracker: 'guest:tracker',
      totalHits: 4,
      timeToExpire: 10,
      isBlocked: true,
      timeToBlockExpire: 30,
    };

    const error = await guard.reject({} as ExecutionContext, detail).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(AppException);
    expect(error).toMatchObject({ code: ErrorCode.RATE_LIMITED });
    expect(error).toMatchObject({ retryAfterMs: 30_000 });
  });
});
