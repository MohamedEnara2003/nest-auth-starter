-- KEYS: [1] failures, [2] lock
-- ARGV: [1] threshold, [2] lock seconds
-- Returns: { 0, lockPttlMs } locked  | { 1, failures } counted
--          { 2, lockPttlMs } newly locked

local lockPttl = redis.call('PTTL', KEYS[2])
if lockPttl > 0 then
  return { 0, lockPttl }
end

local failures = redis.call('INCR', KEYS[1])
if failures == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end

if failures < tonumber(ARGV[1]) then
  return { 1, failures }
end

local lockSeconds = tonumber(ARGV[2])
redis.call('SET', KEYS[2], '1', 'EX', lockSeconds)
redis.call('DEL', KEYS[1])
return { 2, lockSeconds * 1000 }
