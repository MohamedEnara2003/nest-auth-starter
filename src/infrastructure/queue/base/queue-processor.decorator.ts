import { Processor } from '@nestjs/bullmq';
import { QUEUE_CONCURRENCY, QueueName } from '../queue.constants.js';

export const QueueProcessor = (name: QueueName): ClassDecorator =>
  Processor(name, {
    concurrency: QUEUE_CONCURRENCY[name],
    autorun: false, // started in BaseProcessor.onApplicationBootstrap
  });