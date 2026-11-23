// src/infrastructure/queue/queue.module.ts
import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { createBullRootConfig, resolveJobOptions } from './queue.config.js';
import { QUEUE_NAMES } from './queue.constants.js';
import { QueueHealthService } from './queue-health.service.js';


const registeredQueues = Object.values(QUEUE_NAMES).map((name) =>
  BullModule.registerQueueAsync({
    name,
    inject: [ConfigService],
    useFactory: (config: ConfigService) => ({
      defaultJobOptions: resolveJobOptions(name, config),
    }),
  }),
);

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: createBullRootConfig,
    }),
   ...registeredQueues,
  ],
  providers: [QueueHealthService],
  exports: [...registeredQueues , QueueHealthService],
})
export class QueueModule {}