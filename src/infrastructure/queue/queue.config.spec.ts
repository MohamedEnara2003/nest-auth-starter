import { ConfigService } from '@nestjs/config';
import {
  DEFAULT_JOB_OPTIONS,
  QUEUE_NAMES,
} from './queue.constants.js';
import { createBullRootConfig, resolveJobOptions } from './queue.config.js';

describe('queue job options', () => {
  it('uses the single base defaults and only applies mail-specific overrides', () => {
    const config = new ConfigService({
      REDIS_URL: 'redis://localhost:6379',
      MAIL_RETRY_ATTEMPTS: 5,
      MAIL_RETRY_BACKOFF_MS: 750,
    });

    expect(createBullRootConfig(config).defaultJobOptions).toEqual(
      DEFAULT_JOB_OPTIONS,
    );
    expect(resolveJobOptions(QUEUE_NAMES.MAIL, config)).toEqual({
      ...DEFAULT_JOB_OPTIONS,
      attempts: 5,
      backoff: { type: 'exponential', delay: 750 },
      removeOnComplete: true,
      removeOnFail: { age: 3600 },
    });
  });

  it('rejects missing Redis configuration in production', () => {
    const config = new ConfigService({ NODE_ENV: 'production' });
    expect(() => createBullRootConfig(config)).toThrow(
      'REDIS_URL is required in production',
    );
  });
});
