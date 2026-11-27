-- KEYS: [1] code, [2] retry, [3] resend, [4] cooldown, [5] lock
-- ARGV: [1] codeHash, [2] otpTtl, [3] cooldownSeconds,
--       [4] resendWindow, [5] maxResends
-- Returns: { 0, cooldownPttl }      -> on resend cooldown
--          { 1, cooldownPttl }      -> OTP stored, send email
--          { 2, resendWindowPttl }  -> resend limit reached
--          { 3, lockPttl }          -> identifier locked

local lockPttl = redis.call('PTTL', KEYS[5])
if lockPttl > 0 then
  return { 3, lockPttl }
end

local cooldownPttl = redis.call('PTTL', KEYS[4])
if cooldownPttl > 0 then
  return { 0, cooldownPttl }
end

local resendCount = redis.call('INCR', KEYS[3])
if resendCount == 1 then
  redis.call('EXPIRE', KEYS[3], tonumber(ARGV[4]))
end

if resendCount > tonumber(ARGV[5]) then
  return { 2, redis.call('PTTL', KEYS[3]) }
end

redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
redis.call('DEL', KEYS[2])
redis.call('SET', KEYS[4], '1', 'EX', tonumber(ARGV[3]))

return { 1, redis.call('PTTL', KEYS[4]) }
