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
): BullRootModuleOptions => {
  const redisUrl =
    config.get<string>('REDIS_URL') ??
    (config.get<string>('NODE_ENV') === 'production'
      ? undefined
      : 'redis://localhost:6379');
  if (!redisUrl) {
    throw new Error('REDIS_URL is required in production');
  }
  return {
    prefix: REDIS_PREFIXES.QUEUE,
    connection: {
      url: redisUrl,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    },
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  };
};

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