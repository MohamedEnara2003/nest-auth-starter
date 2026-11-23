// src/infrastructure/queue/queue.config.ts
import { REDIS_PREFIXES } from '@infrastructure/redis/constants/redis.constants.js';
import type { BullRootModuleOptions } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import type { JobsOptions } from 'bullmq';
import {
  DEFAULT_JOB_OPTIONS,
  QUEUE_NAMES,
  type QueueName,
} from './queue.constants.js';

export const createBullRootConfig = (
  config: ConfigService,
): BullRootModuleOptions => ({
  prefix: REDIS_PREFIXES.QUEUE,
  connection: {
    url: config.get<string>('REDIS_URL', 'redis://localhost:6379'),
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  },
  defaultJobOptions: DEFAULT_JOB_OPTIONS,
});

export const resolveJobOptions = (
  name: QueueName,
  config: ConfigService,
): JobsOptions => {
  switch (name) {
    case QUEUE_NAMES.MAIL:
      return {
        ...DEFAULT_JOB_OPTIONS,
        attempts: config.get<number>('MAIL_RETRY_ATTEMPTS', 3),
        backoff: {
          type: 'exponential',
          delay: config.get<number>('MAIL_RETRY_BACKOFF_MS', 500),
        },
        removeOnComplete: true,
        removeOnFail: { age: 60 * 60 },
      };
    default:
      return DEFAULT_JOB_OPTIONS;
  }
};