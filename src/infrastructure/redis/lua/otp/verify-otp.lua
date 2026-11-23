-- KEYS: [1] code, [2] retry, [3] resend, [4] cooldown, [5] lock
-- ARGV: [1] codeHash, [2] maxRetries, [3] lockSeconds
-- Returns: { 0, 0 } expired | { 1, 0 } valid
--          { 2, lockPttlMs } locked | { 3, remainingAttempts } invalid

local lockPttl = redis.call('PTTL', KEYS[5])
if lockPttl > 0 then
  return { 2, lockPttl }
end

local storedCode = redis.call('GET', KEYS[1])
if not storedCode then
  return { 0, 0 }
end

if storedCode == ARGV[1] then
  redis.call('DEL', KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5])
  return { 1, 0 }
end

local retryCount = redis.call('INCR', KEYS[2])
local codePttl = redis.call('PTTL', KEYS[1])
if codePttl > 0 then
  redis.call('PEXPIRE', KEYS[2], codePttl)
end

local maxRetries = tonumber(ARGV[2])
if retryCount >= maxRetries then
  redis.call('DEL', KEYS[1], KEYS[2])
  local lockSeconds = tonumber(ARGV[3])
  redis.call('SET', KEYS[5], '1', 'EX', lockSeconds)
  return { 2, lockSeconds * 1000 }
end

return { 3, maxRetries - retryCount }
