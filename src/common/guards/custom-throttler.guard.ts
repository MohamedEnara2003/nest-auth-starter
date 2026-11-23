import { AUTH_THROTTLE_KEY } from '@common/decorators/auth-throttle.decorator.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { extractDeviceInfo } from '@common/helpers/agent-info.helper.js';
import { ExecutionContext, Injectable } from '@nestjs/common';
import {
  ThrottlerGuard,
  ThrottlerLimitDetail,
  type ThrottlerRequest,
} from '@nestjs/throttler';
import { createHash } from 'node:crypto';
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
    _throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    throw AppException.tooManyRequests();
  }

  private getUserTracker(userId: string): string {
    return `user:${userId}`;
  }

  private getGuestTracker(req: FastifyRequest): string {
    const device = extractDeviceInfo(req);
    const deviceFingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          deviceId: device.deviceId ?? '',
          userAgent: device.userAgent,
          browser: device.browser,
          operatingSystem: device.operatingSystem,
          deviceType: device.deviceType,
        }),
      )
      .digest('hex');
    const ip = device.ipAddress || UNKNOWN_IP_FALLBACK;

    return `guest:${ip}:${deviceFingerprint}`;
  }
}
