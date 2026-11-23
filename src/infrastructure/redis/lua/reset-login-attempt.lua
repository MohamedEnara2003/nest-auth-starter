-- KEYS: [1] failures, [2] lock
-- Clears the failure count and any active lock; the lock level is preserved
-- so repeated lockouts keep backing off until its own TTL expires.

redis.call('DEL', KEYS[1], KEYS[2])
return 1