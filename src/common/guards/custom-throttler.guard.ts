import { AUTH_THROTTLE_KEY } from '@common/decorators/auth-throttle.decorator.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { normalizeIp } from '@common/utils/ip.util.js';
import { ExecutionContext, Injectable } from '@nestjs/common';
import {
  ThrottlerGuard,
  ThrottlerLimitDetail,
  type ThrottlerRequest,
} from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';

const UNKNOWN_IP_FALLBACK = 'unknown-ip';

@Injectable()
export class CustomThrottlerGuard extends ThrottlerGuard {
  protected override async handleRequest(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    const name = requestProps.throttler.name;
    if (name?.startsWith('auth')) {
      const allowed = this.reflector.getAllAndOverride<readonly string[]>(
        AUTH_THROTTLE_KEY,
        [requestProps.context.getHandler(), requestProps.context.getClass()],
      );
      if (!allowed?.includes(name)) {
        return true;
      }
    }
    return super.handleRequest(requestProps);
  }

  protected async getTracker(req: FastifyRequest): Promise<string> {
    const userId = req.user?.userId?.trim();
    return userId ? this.getUserTracker(userId) : this.getGuestTracker(req);
  }

  protected async throwThrottlingException(
    _context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    const retryAfterSeconds =
      throttlerLimitDetail.timeToBlockExpire > 0
        ? throttlerLimitDetail.timeToBlockExpire
        : throttlerLimitDetail.timeToExpire;
    throw AppException.tooManyRequests(
      undefined,
      undefined,
      retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : undefined,
    );
  }

  private getUserTracker(userId: string): string {
    return `user:${userId}`;
  }

  private getGuestTracker(req: FastifyRequest): string {
    const ip = normalizeIp(req.ip ?? '') || UNKNOWN_IP_FALLBACK;
    return `guest:${ip}`;
  }
}
