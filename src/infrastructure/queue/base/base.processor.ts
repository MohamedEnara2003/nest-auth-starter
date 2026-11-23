import { AppLogger } from '@common/logger/logger.service.js';
import { WorkerHost } from '@nestjs/bullmq';
import { OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, UnrecoverableError } from 'bullmq';

export abstract class BaseProcessor<TData = unknown, TResult = void>
  extends WorkerHost
  implements OnApplicationBootstrap
{
  protected constructor(
    protected readonly config: ConfigService,
    protected readonly logger: AppLogger,
    /** Jobs older than this are failed without retry (e.g. expired OTPs). */
    private readonly maxJobAgeMs?:
      number | ((job: Job<TData, TResult, string>) => number | undefined),
  ) {
    super();
  }

  /** Implement the actual job logic. Throw to retry, throw UnrecoverableError to give up. */
  protected abstract handle(job: Job<TData, TResult, string>): Promise<TResult>;

  /** Called once after the last attempt failed. Override for alerts / dead-letter handling. */
  protected onPermanentFailure(
    _job: Job<TData, TResult, string>,
    _error: Error,
  ): void | Promise<void> {}

  protected failureDetail(
    _job: Job<TData, TResult, string>,
    error: Error,
  ): string {
    return error.message;
  }

  async process(job: Job<TData, TResult, string>): Promise<TResult> {
    const maxJobAgeMs =
      typeof this.maxJobAgeMs === 'function'
        ? this.maxJobAgeMs(job)
        : this.maxJobAgeMs;
    if (maxJobAgeMs !== undefined && Date.now() - job.timestamp > maxJobAgeMs) {
      throw new UnrecoverableError(
        `Job ${job.id} (${job.name}) expired before processing`,
      );
    }
    return this.handle(job);
  }

  onApplicationBootstrap(): void {
    const worker = this.worker;

    worker.on('failed', (job, error) =>
      this.handleFailed(job as Job<TData, TResult, string> | undefined, error),
    );
    worker.on('error', (error) =>
      this.logger.error(
        `[${worker.name}] worker error`,
        error.stack ?? error.message,
      ),
    );
    worker.on('stalled', (jobId) =>
      this.logger.error(
        `[${worker.name}] job ${jobId} stalled`,
        'Job lock was lost, it will be re-queued',
      ),
    );

    if (!this.config.getOrThrow<boolean>('QUEUE_WORKERS_ENABLED')) {
      this.logger.log(`[${worker.name}] workers disabled on this instance`);
      return;
    }

    void worker
      .run()
      .catch((error: unknown) =>
        this.logger.error(
          `[${worker.name}] worker crashed`,
          error instanceof Error
            ? (error.stack ?? error.message)
            : String(error),
        ),
      );
  }

  private handleFailed(
    job: Job<TData, TResult, string> | undefined,
    error: Error,
  ): void {
    if (!job) return;

    const maxAttempts = job.opts.attempts ?? 1;
    const isFinal =
      error.name === 'UnrecoverableError' || job.attemptsMade >= maxAttempts;

    // Never log job.data: it may contain OTPs and email addresses.
    this.logger.error(
      `[${job.queueName}] job ${job.id} (${job.name}) ` +
        `${isFinal ? 'FAILED permanently' : 'failed, will retry'} ` +
        `[attempt ${job.attemptsMade}/${maxAttempts}]`,
      this.failureDetail(job, error),
    );

    if (!isFinal) return;

    void Promise.resolve(this.onPermanentFailure(job, error)).catch(
      (hookError: unknown) =>
        this.logger.error(
          `[${job.queueName}] onPermanentFailure hook threw`,
          hookError instanceof Error ? hookError.message : String(hookError),
        ),
    );
  }
}
