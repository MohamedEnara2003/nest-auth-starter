import type { Job, JobsOptions, Queue } from 'bullmq';

/**
 * TJobMap maps job name -> payload type, so `add()` is fully typed:
 *   add(MailJobName.SEND_OTP, payload)   // payload checked against the map
 */
export abstract class BaseProducer<TJobMap extends Record<string, unknown>> {
  protected constructor(protected readonly queue: Queue) {}

  protected add<K extends keyof TJobMap & string>(
    name: K,
    data: TJobMap[K],
    options?: JobsOptions,
  ): Promise<Job> {
    return this.queue.add(name, data, options);
  }


  protected addBulk<K extends keyof TJobMap & string>(
    jobs: Array<{ name: K; data: TJobMap[K]; opts?: JobsOptions }>,
  ): Promise<Job[]> {
    return this.queue.addBulk(jobs);
  }
}