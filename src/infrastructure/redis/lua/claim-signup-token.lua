if redis.call('EXISTS', KEYS[1]) ~= 1 then
  return 0
end
local claimed = redis.call('SET', KEYS[2], ARGV[1], 'EX', ARGV[2], 'NX')
if not claimed then
  return 0
end
return 1
