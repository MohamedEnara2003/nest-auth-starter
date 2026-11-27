import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { SessionRevocationWriter } from './session-revocation-writer.service.js';

describe('SessionRevocationWriter', () => {
  let writer: SessionRevocationWriter;
  let authState: {
    markRevoked: ReturnType<typeof vi.fn>;
    deleteActive: ReturnType<typeof vi.fn>;
  };
  let logger: {
    error: ReturnType<typeof vi.fn>;
    securityEvent: ReturnType<typeof vi.fn>;
  };
  const operations: string[] = [];

  beforeEach(() => {
    operations.length = 0;
    authState = {
      markRevoked: vi.fn(async () => {
        operations.push('redis-fence');
      }),
      deleteActive: vi.fn(async () => {
        operations.push('redis-delete');
      }),
    };
    logger = { error: vi.fn(), securityEvent: vi.fn() };
    writer = new SessionRevocationWriter(
      authState as unknown as AuthStateService,
      logger as unknown as AppLogger,
    );
  });

  it('retries the revocation fence before deleting active JTI state', async () => {
    vi.useFakeTimers();
    authState.markRevoked
      .mockImplementationOnce(async () => {
        operations.push('redis-fence');
        throw new Error('timeout');
      })
      .mockImplementationOnce(async () => {
        operations.push('redis-fence');
        throw new Error('timeout');
      })
      .mockImplementationOnce(async () => {
        operations.push('redis-fence');
      });

    try {
      const operation = writer.revokeMany(['session-id']);
      await vi.runAllTimersAsync();
      await operation;
    } finally {
      vi.useRealTimers();
    }

    expect(operations).toEqual([
      'redis-fence',
      'redis-fence',
      'redis-fence',
      'redis-delete',
    ]);
    expect(authState.markRevoked).toHaveBeenCalledTimes(3);
    expect(authState.deleteActive).toHaveBeenCalledOnce();
  });

  it('continues to active-JTI deletion after fence retries are exhausted', async () => {
    vi.useFakeTimers();
    authState.markRevoked.mockRejectedValue(new Error('unavailable'));

    try {
      const operation = writer.revokeMany(['session-id']);
      await vi.runAllTimersAsync();
      await operation;
    } finally {
      vi.useRealTimers();
    }

    expect(authState.markRevoked).toHaveBeenCalledTimes(3);
    expect(authState.deleteActive).toHaveBeenCalledOnce();
    expect(logger.securityEvent).toHaveBeenCalledWith(
      'auth.revocation_fence_failed',
      expect.objectContaining({
        sessionId: 'session-id',
        attempts: 3,
        outcome: 'failure',
      }),
      'error',
    );
  });

  it('logs exhausted active-JTI deletion retries without undoing DB revocation', async () => {
    vi.useFakeTimers();
    authState.deleteActive.mockRejectedValue(new Error('unavailable'));

    try {
      const operation = writer.revokeMany(['session-id']);
      await vi.runAllTimersAsync();
      await operation;
    } finally {
      vi.useRealTimers();
    }

    expect(authState.deleteActive).toHaveBeenCalledTimes(3);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('access will expire naturally'),
      expect.any(String),
      expect.objectContaining({ sessionId: 'session-id', attempts: 3 }),
    );
  });

  it('revokes every session passed to a batch', async () => {
    await writer.revokeMany(['session-a', 'session-b']);

    expect(authState.markRevoked.mock.calls.map(([id]) => id)).toEqual([
      'session-a',
      'session-b',
    ]);
    expect(authState.deleteActive.mock.calls.map(([id]) => id)).toEqual([
      'session-a',
      'session-b',
    ]);
  });
});
