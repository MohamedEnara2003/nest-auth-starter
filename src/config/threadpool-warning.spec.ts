import { warnIfInsufficientThreadpoolSize } from './threadpool-warning.js';

describe('warnIfInsufficientThreadpoolSize', () => {
  it('warns when the configured threadpool cannot exceed Argon2 concurrency', () => {
    const logger = { warn: vi.fn() };

    warnIfInsufficientThreadpoolSize(undefined, 4, logger);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('UV_THREADPOOL_SIZE (4)'),
    );
  });

  it('does not warn when the process threadpool has sufficient headroom', () => {
    const logger = { warn: vi.fn() };

    warnIfInsufficientThreadpoolSize('8', 4, logger);

    expect(logger.warn).not.toHaveBeenCalled();
  });
});
