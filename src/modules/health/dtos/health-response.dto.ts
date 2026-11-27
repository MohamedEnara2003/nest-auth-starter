import {
  ApiExtraModels,
  ApiProperty,
  getSchemaPath,
} from '@nestjs/swagger';
import {
  type DependencyStatus,
  HealthStatus,
} from '../types/health.types.js';

export const DEPENDENCY_STATUS_VALUES: readonly DependencyStatus[] = [
  'up',
  'down',
  'not_configured',
] as const;

export class LivenessResponseDto {
  @ApiProperty({
    description: 'Process liveness status (`"ok"` when the HTTP server event loop is responsive).',
    enum: [HealthStatus.OK],
    example: HealthStatus.OK,
  })
  status!: HealthStatus.OK;
}

export class ReadinessChecksDto {
  @ApiProperty({
    description: 'PostgreSQL connectivity check result (`SELECT 1` with 2000ms timeout).',
    enum: DEPENDENCY_STATUS_VALUES,
    example: 'up',
  })
  database!: DependencyStatus;

  @ApiProperty({
    description:
      'Redis connectivity check result (`PING` with 2000ms timeout; `"not_configured"` only outside production when `REDIS_URL` is unset).',
    enum: DEPENDENCY_STATUS_VALUES,
    example: 'up',
  })
  redis!: DependencyStatus;
}

export class ReadinessResponseDto {
  @ApiProperty({
    description:
      'Aggregate readiness state (`"ok"` when database is `"up"` and Redis is `"up"` or `"not_configured"`). When either check is `"down"`, the endpoint throws `503 Service Unavailable`.',
    enum: HealthStatus,
    enumName: 'HealthStatus',
    example: HealthStatus.OK,
  })
  status!: HealthStatus;

  @ApiProperty({
    description: 'Per-dependency connectivity status breakdown.',
    type: () => ReadinessChecksDto,
  })
  checks!: ReadinessChecksDto;
}

export class QueueMetricsDto {
  @ApiProperty({
    description: 'Whether processing on this BullMQ queue is currently paused.',
    type: Boolean,
    example: false,
  })
  paused!: boolean;

  @ApiProperty({
    description: 'Number of jobs waiting to be picked up by a worker.',
    type: Number,
    minimum: 0,
    example: 0,
  })
  waiting!: number;

  @ApiProperty({
    description: 'Number of jobs currently being processed.',
    type: Number,
    minimum: 0,
    example: 0,
  })
  active!: number;

  @ApiProperty({
    description: 'Number of delayed/scheduled jobs waiting for their backoff or run timestamp.',
    type: Number,
    minimum: 0,
    example: 0,
  })
  delayed!: number;

  @ApiProperty({
    description: 'Number of failed jobs retained in the queue.',
    type: Number,
    minimum: 0,
    example: 0,
  })
  failed!: number;
}

@ApiExtraModels(QueueMetricsDto)
export class QueuesHealthResponseDto {
  @ApiProperty({
    description:
      '`"ok"` when all registered BullMQ queues are unpaused and have zero failed jobs; `"degraded"` if any queue is paused or has `failed > 0`.',
    enum: ['ok', 'degraded'],
    example: 'ok',
  })
  status!: 'ok' | 'degraded';

  @ApiProperty({
    description: 'Map of BullMQ queue name (for example `"mail"`) to live job counts and pause state.',
    type: 'object',
    additionalProperties: { $ref: getSchemaPath(QueueMetricsDto) },
    example: {
      mail: {
        paused: false,
        waiting: 0,
        active: 0,
        delayed: 0,
        failed: 0,
      },
    },
  })
  queues!: Record<string, QueueMetricsDto>;
}
