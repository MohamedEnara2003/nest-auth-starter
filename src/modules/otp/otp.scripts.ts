import { loadLuaScript } from '@infrastructure/redis/lua/lua-script.js';

export const OTP_SCRIPTS = {
  request: loadLuaScript('otp/request-otp.lua'),
  verify: loadLuaScript('otp/verify-otp.lua'),
  rollback: loadLuaScript('otp/rollback-request-otp.lua'),
} as const;