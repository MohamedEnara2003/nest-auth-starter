if redis.call('EXISTS', KEYS[1]) ~= 1 then
  return 0
end

local ttl = redis.call('TTL', KEYS[1])
if ttl <= 0 then
  return 0
end

local claimed = redis.call('SET', KEYS[2], ARGV[1], 'EX', ttl, 'NX')
if not claimed then
  return 0
end

return 1
