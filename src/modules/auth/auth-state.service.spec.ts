import {
  AuthStateRedisError,
  AuthStateService,
  AuthStateTokenExpiredError,
} from '@infrastructure/redis/services/auth-state.service.js';

describe('AuthStateService', () => {
  const redis = {
    set: vi.fn(),
    eval: vi.fn(),
    get: vi.fn(),
    mget: vi.fn(),
    del: vi.fn(),
  };
  const service = new AuthStateService(redis as never);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('atomically writes the active jti only when no revocation fence exists', async () => {
    redis.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    await expect(
      service.setActiveJtiUnlessRevoked('session-1', 'jti-1', 600),
    ).resolves.toBe(true);
    await expect(
      service.setActiveJtiUnlessRevoked('session-1', 'jti-2', 600),
    ).resolves.toBe(false);

    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('EXISTS', KEYS[2])"),
      2,
      'auth:at:{session-1}',
      'auth:revoked:{session-1}',
      'jti-1',
      600,
    );
  });

  it('rejects expired state without issuing a Redis command', async () => {
    await expect(
      service.setActiveJtiUnlessRevoked('session-1', 'jti-1', 0),
    ).rejects.toBeInstanceOf(AuthStateTokenExpiredError);
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it('reads active and revoked state atomically and wraps Redis failures', async () => {
    redis.mget.mockResolvedValueOnce(['jti-1', null]).mockResolvedValueOnce([
      'jti-1',
      '1',
    ]);
    await expect(service.getSnapshot('session-1')).resolves.toEqual({
      activeJti: 'jti-1',
      revoked: false,
    });
    await expect(service.getSnapshot('session-1')).resolves.toEqual({
      activeJti: 'jti-1',
      revoked: true,
    });

    redis.get.mockResolvedValueOnce(null);
    await expect(service.getActiveJti('session-1')).resolves.toBeNull();
    redis.get.mockRejectedValueOnce(new Error('connection lost'));
    await expect(service.getActiveJti('session-1')).rejects.toBeInstanceOf(
      AuthStateRedisError,
    );

    redis.mget.mockRejectedValueOnce(new Error('connection lost'));
    await expect(service.getSnapshot('session-1')).rejects.toBeInstanceOf(
      AuthStateRedisError,
    );
  });

  it('deletes only the matching auth-state key', async () => {
    redis.set.mockResolvedValueOnce('OK');
    await service.markRevoked('session-1');
    expect(redis.set).toHaveBeenCalledWith(
      'auth:revoked:{session-1}',
      '1',
      'EX',
      660,
    );

    await service.deleteActive('session-1');

    expect(redis.del).toHaveBeenCalledWith('auth:at:{session-1}');
  });
});
