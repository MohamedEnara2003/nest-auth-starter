import type { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import type { AppLogger } from '@common/logger/logger.service.js';
import type { PasswordResetTokenRepository } from '../repositories/password-reset-token.repository.js';
import { PasswordResetCleanupService } from './password-reset-cleanup.service.js';

describe('PasswordResetCleanupService', () => {
  it('acquires the Redis leader lock and prunes expired/used tokens older than retention', async () => {
    const pruneOlderThan = vi.fn().mockResolvedValue(12);
    const redisSet = vi.fn().mockResolvedValue('OK');
    const loggerError = vi.fn();
    const service = new PasswordResetCleanupService(
      { pruneOlderThan } as unknown as PasswordResetTokenRepository,
      { set: redisSet } as unknown as Redis,
      { getOrThrow: vi.fn().mockReturnValue(7) } as unknown as ConfigService,
      { error: loggerError } as unknown as AppLogger,
    );

    await service.cleanup();

    expect(redisSet).toHaveBeenCalledWith(
      'auth:lock:cron:password-reset-cleanup',
      '1',
      'EX',
      3600,
      'NX',
    );
    expect(pruneOlderThan).toHaveBeenCalledWith(expect.any(Date));
    expect(loggerError).not.toHaveBeenCalled();
  });

  it('skips pruning when another pod holds the cron lock', async () => {
    const pruneOlderThan = vi.fn();
    const service = new PasswordResetCleanupService(
      { pruneOlderThan } as unknown as PasswordResetTokenRepository,
      { set: vi.fn().mockResolvedValue(null) } as unknown as Redis,
      { getOrThrow: vi.fn().mockReturnValue(7) } as unknown as ConfigService,
      { error: vi.fn() } as unknown as AppLogger,
    );

    await service.cleanup();

    expect(pruneOlderThan).not.toHaveBeenCalled();
  });

  it('logs Redis or DB errors without throwing unhandled rejections', async () => {
    const failure = new Error('redis down');
    const loggerError = vi.fn();
    const service = new PasswordResetCleanupService(
      { pruneOlderThan: vi.fn() } as unknown as PasswordResetTokenRepository,
      { set: vi.fn().mockRejectedValue(failure) } as unknown as Redis,
      { getOrThrow: vi.fn().mockReturnValue(7) } as unknown as ConfigService,
      { error: loggerError } as unknown as AppLogger,
    );

    await expect(service.cleanup()).resolves.toBeUndefined();
    expect(loggerError).toHaveBeenCalledWith(
      'Expired password reset token cleanup failed',
      failure.stack,
    );
  });
});
