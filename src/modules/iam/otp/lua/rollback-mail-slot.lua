-- Best-effort undo when the email could not be enqueued.
-- KEYS: [1] cooldown, [2] resend
-- ARGV: [1] slotToken

if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1])
  if redis.call('EXISTS', KEYS[2]) == 1 then
    redis.call('DECR', KEYS[2])
  end
  return 1
end
return 0
