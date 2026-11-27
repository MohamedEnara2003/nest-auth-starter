// health.controller.ts
import { Controller, Get, HttpStatus } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '@common/decorators/public.decorator.js';
import { ResponseMessage } from '@common/decorators/response-message.decorator.js';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import {
  ApiStandardErrorResponse,
  ApiWrappedResponse,
} from '@common/swagger/api-envelope.decorator.js';
import { SWAGGER_TAGS } from '@common/swagger/swagger.constants.js';
import {
  LivenessResponseDto,
  QueuesHealthResponseDto,
  ReadinessResponseDto,
} from './dtos/health-response.dto.js';
import { HealthService } from './health.service.js';
import { ReadinessResponse } from './types/health.types.js';

@ApiTags(SWAGGER_TAGS.HEALTH)
@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @ResponseMessage('response.health.live')
  @ApiOperation({
    summary: 'Check service liveness',
    description:
      'Public, unthrottled liveness probe. Confirms the Node.js event loop and HTTP server are responsive without querying external infrastructure.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Process is alive and serving HTTP traffic.',
    model: LivenessResponseDto,
    messageExample: 'Service is alive.',
    pathExample: '/api/v1/health',
  })
  liveness() {
    return this.health.liveness();
  }

  @Get('ready')
  @ResponseMessage('response.health.ready')
  @ApiOperation({
    summary: 'Check PostgreSQL and Redis readiness',
    description:
      'Public, unthrottled readiness probe. Executes a `SELECT 1` query against PostgreSQL and a `PING` command against Redis (each bounded by a `2000ms` timeout). Returns `200 OK` when PostgreSQL is `up` and Redis is `up` (or `not_configured` outside production); throws `503 Service Unavailable` if either dependency is `down`.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'All required backing data stores are reachable.',
    model: ReadinessResponseDto,
    messageExample: 'Service is ready.',
    pathExample: '/api/v1/health/ready',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'PostgreSQL or Redis health check timed out or failed.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/health/ready',
  })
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
  @ApiOperation({
    summary: 'Inspect BullMQ background queue health',
    description:
      'Public, unthrottled operational probe reporting job counts (`waiting`, `active`, `delayed`, `failed`) and pause state for each registered BullMQ queue (`mail`). Reports `status: "degraded"` inside a `200 OK` envelope when any queue is paused or has `failed > 0`.',
  })
  @ApiWrappedResponse({
    status: HttpStatus.OK,
    description: 'Queue health snapshot retrieved.',
    model: QueuesHealthResponseDto,
    messageExample: 'Queue health status retrieved successfully.',
    pathExample: '/api/v1/health/queues',
  })
  @ApiStandardErrorResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Backing Redis connection for BullMQ is unavailable.',
    errorCode: ErrorCode.SERVICE_UNAVAILABLE,
    messageExample: 'The service is temporarily unavailable.',
    pathExample: '/api/v1/health/queues',
  })
  async queues() {
    const queuesHealth = await this.health.checkQueues();
    return queuesHealth;
  }
}
