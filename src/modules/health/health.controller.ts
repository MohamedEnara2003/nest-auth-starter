// health.controller.ts
import { Controller, Get } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '@common/decorators/public.decorator.js';
import { ResponseMessage } from '@common/decorators/response-message.decorator.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { HealthService } from './health.service.js';
import { ReadinessResponse } from './types/health.types.js';

@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
  private readonly health: HealthService ,

  ) {}

  @Get()
  @ResponseMessage('response.health.live')
  liveness() {
    return this.health.liveness();
  }


  @Get('ready')
  @ResponseMessage('response.health.ready')
  async readiness(): Promise<ReadinessResponse> {
    const result = await this.health.readiness();
    if (
      result.checks.database === 'down' ||
      result.checks.redis === 'down'
    ) {
      throw AppException.serviceUnavailable(ErrorCode.SERVICE_UNAVAILABLE);
    }
    return result;
  }

  @Get('queues')
  @ResponseMessage('response.health.queues')
  async queues() {
  const queuesHealth = await this.health.checkQueues();
  return queuesHealth
  }
}
