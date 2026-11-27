-- KEYS: [1] cooldown, [2] resend
-- ARGV: [1] slotToken, [2] cooldownSeconds, [3] resendWindowSeconds, [4] maxResends
-- Returns: 1 -> slot acquired, 0 -> on cooldown or window limit reached

if redis.call('PTTL', KEYS[1]) > 0 then
  return 0
end

local count = redis.call('INCR', KEYS[2])
if count == 1 then
  redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]))
end

if count > tonumber(ARGV[4]) then
  return 0
end

redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
return 1
