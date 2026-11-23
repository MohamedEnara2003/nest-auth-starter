-- KEYS: [1] lock
-- Returns the remaining lock time in milliseconds, or 0 when unlocked.

local ttl = redis.call('PTTL', KEYS[1])
if ttl > 0 then
  return ttl
end
return 0