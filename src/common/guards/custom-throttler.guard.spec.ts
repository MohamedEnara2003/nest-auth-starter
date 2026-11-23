import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { CustomThrottlerGuard } from '@common/guards/custom-throttler.guard.js';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerLimitDetail, ThrottlerStorage } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';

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
    } as FastifyRequest;

    await expect(guard.track(request)).resolves.toBe('user:user-123');
  });

  it('tracks guests by normalized IP and a hashed device fingerprint', async () => {
    const makeRequest = (deviceId: string) =>
      ({
        ip: '203.0.113.8',
        headers: { 'user-agent': 'Mozilla/5.0 (Test Browser)' },
        cookies: { deviceId },
      }) as FastifyRequest;

    const tracker = await guard.track(makeRequest('device-123456'));
    const differentDeviceTracker = await guard.track(
      makeRequest('device-654321'),
    );

    expect(tracker).toMatch(/^guest:203\.0\.113\.8:[a-f0-9]{64}$/);
    expect(tracker).not.toBe(differentDeviceTracker);
    expect(tracker).not.toContain('Mozilla');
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
  });
});
