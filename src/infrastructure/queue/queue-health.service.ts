import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { QUEUE_NAMES } from './queue.constants.js';

export interface QueueStatus {
  paused: boolean;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
}

@Injectable()
export class QueueHealthService {
  constructor(private readonly moduleRef: ModuleRef) {}

  async check(): Promise<Record<string, QueueStatus>> {
    const entries = await Promise.all(
      Object.values(QUEUE_NAMES).map(async (name) => {
        const queue = this.moduleRef.get<Queue>(getQueueToken(name), { strict: false });
        const [counts, paused] = await Promise.all([
          queue.getJobCounts('waiting', 'active', 'delayed', 'failed'),
          queue.isPaused(),
        ]);
        const status: QueueStatus = {
          paused,
          waiting: counts.waiting ?? 0,
          active: counts.active ?? 0,
          delayed: counts.delayed ?? 0,
          failed: counts.failed ?? 0,
        };
        return [name, status] as const;
      }),
    );
    return Object.fromEntries(entries);
  }
}