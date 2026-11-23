import type { AppLogger } from '@common/logger/logger.service.js';

const NODE_DEFAULT_THREADPOOL_SIZE = 4;

export function warnIfInsufficientThreadpoolSize(
  configuredSize: string | undefined,
  argon2MaxConcurrency: number,
  logger: Pick<AppLogger, 'warn'>,
): void {
  const parsedSize = configuredSize?.trim()
    ? Number(configuredSize)
    : NODE_DEFAULT_THREADPOOL_SIZE;
  const threadpoolSize =
    Number.isInteger(parsedSize) && parsedSize > 0
      ? parsedSize
      : NODE_DEFAULT_THREADPOOL_SIZE;

  if (threadpoolSize <= argon2MaxConcurrency) {
    logger.warn(
      `UV_THREADPOOL_SIZE (${threadpoolSize}) must exceed ARGON2_MAX_CONCURRENCY ` +
        `(${argon2MaxConcurrency}); set it before Node starts.`,
    );
  }
}
