-- Best-effort undo when the email could not be enqueued.
-- KEYS: [1] code, [2] cooldown, [3] resend
-- ARGV: [1] codeHash (rollback only if the code is still ours)

if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1], KEYS[2])
  if redis.call('EXISTS', KEYS[3]) == 1 then
    redis.call('DECR', KEYS[3])
  end
  return 1
end
return 0