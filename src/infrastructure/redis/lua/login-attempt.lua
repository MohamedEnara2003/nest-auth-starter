-- KEYS: [1] failures, [2] lock, [3] lock level
-- ARGV: [1] threshold, [2] failure window ms, [3] base lock seconds,
--       [4] max lock seconds, [5] lock level ttl seconds
-- Returns: { 0, lockPttlMs } locked  | { 1, failures } counted
--          { 2, lockPttlMs } newly locked

local lockPttl = redis.call('PTTL', KEYS[2])
if lockPttl > 0 then
  return { 0, lockPttl }
end

local failures = redis.call('INCR', KEYS[1])
if failures == 1 then
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]))
end

if failures < tonumber(ARGV[1]) then
  return { 1, failures }
end

local level = redis.call('INCR', KEYS[3])
if level == 1 then
  redis.call('EXPIRE', KEYS[3], tonumber(ARGV[5]))
end

local duration = tonumber(ARGV[3]) * (2 ^ (level - 1))
if duration > tonumber(ARGV[4]) then
  duration = tonumber(ARGV[4])
end
redis.call('SET', KEYS[2], '1', 'EX', duration)
redis.call('DEL', KEYS[1])
return { 2, duration * 1000 }