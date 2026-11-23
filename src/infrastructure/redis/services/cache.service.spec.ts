import type { Redis } from 'ioredis';
import {
  CacheDeserializationError,
  CacheSerializationError,
  CacheService,
} from './cache.service.js';
import { buildRedisKey } from '../constants/redis.constants.js';
import { RedisUnavailableError } from '../redis.errors.js';

describe('CacheService', () => {
  it('uses EVALSHA and falls back to EVAL on NOSCRIPT', async () => {
    const redis = {
      evalsha: vi
        .fn()
        .mockRejectedValueOnce(new Error('NOSCRIPT No matching script'))
        .mockResolvedValueOnce([1, 60_000]),
      eval: vi.fn().mockResolvedValue([1, 60_000]),
    } as unknown as Redis;
    const service = new CacheService(redis);
    const script = {
      name: 'otp/request-otp.lua',
      source: 'return {1, 60000}',
      sha: 'script-sha',
    };

    await expect(
      service.runScript(script, ['otp:{id}:code'], [123456]),
    ).resolves.toEqual([1, 60_000]);
    expect(redis.evalsha).toHaveBeenCalledWith(
      'script-sha',
      1,
      'otp:{id}:code',
      123456,
    );
    expect(redis.eval).toHaveBeenCalledWith(
      'return {1, 60000}',
      1,
      'otp:{id}:code',
      123456,
    );
  });
  it('serializes objects and adds integer TTL jitter', async () => {
    const redisSet = vi.fn().mockResolvedValue('OK');
    const redis = { set: redisSet } as unknown as Redis;
    const service = new CacheService(redis);
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);

    await service.set(
      'key',
      { value: true },
      { ttlSeconds: 100, jitterSeconds: 10 },
    );

    expect(redisSet).toHaveBeenCalledWith(
      'cache:key',
      '{"value":true}',
      'EX',
      105,
    );
    random.mockRestore();
  });

  it('serializes strings consistently and deserializes them', async () => {
    const redis = {
      set: vi.fn().mockResolvedValue('OK'),
      get: vi.fn().mockResolvedValue('"value"'),
    } as unknown as Redis;
    const service = new CacheService(redis);

    await service.set('key', 'value');
    expect(redis.set).toHaveBeenCalledWith(
      'cache:key',
      '"value"',
      'EX',
      300,
    );
    await expect(service.get<string>('key')).resolves.toBe('value');
  });

  it('rejects unsupported serialization values', async () => {
    const service = new CacheService({} as Redis);

    await expect(service.set('key', 1n)).rejects.toBeInstanceOf(
      CacheSerializationError,
    );
  });

  it('throws when cached data is invalid JSON', async () => {
    const redis = {
      get: vi.fn().mockResolvedValue('not-json'),
    } as unknown as Redis;
    const service = new CacheService(redis);

    await expect(service.get('key')).rejects.toBeInstanceOf(
      CacheDeserializationError,
    );
  });

  it('distinguishes Redis command failures from missing cache entries', async () => {
    const redis = {
      get: vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(
        new Error('connection lost'),
      ),
      evalsha: vi.fn().mockRejectedValue(new Error('connection lost')),
    } as unknown as Redis;
    const service = new CacheService(redis);

    await expect(service.get('missing')).resolves.toBeNull();
    await expect(service.get('unavailable')).rejects.toBeInstanceOf(
      RedisUnavailableError,
    );
    await expect(
      service.runScript(
        { name: 'test.lua', source: 'return 1', sha: 'test-sha' },
        ['key'],
      ),
    ).rejects.toBeInstanceOf(RedisUnavailableError);
  });

  it('validates TTL values', async () => {
    const service = new CacheService({} as Redis);

    await expect(
      service.set('key', 'value', { ttlSeconds: -1 }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      service.set('key', 'value', { jitterSeconds: 1.5 }),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it('uses a cache-aside factory once for concurrent remember calls', async () => {
    const redis = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
    } as unknown as Redis;
    const service = new CacheService(redis);
    const factory = vi.fn().mockResolvedValue({ value: true });

    const first = service.remember('key', 30, factory);
    const second = service.remember('key', 30, factory);

    await expect(first).resolves.toEqual({ value: true });
    await expect(second).resolves.toEqual({ value: true });
    expect(factory).toHaveBeenCalledOnce();
  });

  it('uses SCAN followed by UNLINK and returns the deleted count', async () => {
    const redis = {
      scan: vi
        .fn()
        .mockResolvedValueOnce(['17', ['cache:user:1', 'cache:user:2']])
        .mockResolvedValueOnce(['0', ['cache:user:3']]),
      unlink: vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(1),
    } as unknown as Redis;
    const service = new CacheService(redis);

    await expect(service.delByPattern('user:*')).resolves.toBe(3);
    expect(redis.scan).toHaveBeenNthCalledWith(
      1,
      '0',
      'MATCH',
      'cache:user:*',
      'COUNT',
      100,
    );
  });

  it('builds colon-separated keys and keeps OTP identifiers hashed', () => {
    expect(buildRedisKey('cache', 'users', '123')).toBe('cache:users:123');
    expect(buildRedisKey('otp', '{012345abcdef}:code')).toBe(
      'otp:{012345abcdef}:code',
    );
  });
});
