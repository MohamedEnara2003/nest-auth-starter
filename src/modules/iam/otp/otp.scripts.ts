import { loadLuaScript } from '@infrastructure/redis/lua/lua-script.js';

export const OTP_SCRIPTS = {
  request: loadLuaScript('lua/request-otp.lua', import.meta.dirname),
  verify: loadLuaScript('lua/verify-otp.lua', import.meta.dirname),
  rollback: loadLuaScript('lua/rollback-request-otp.lua', import.meta.dirname),
  acquireMailSlot: loadLuaScript(
    'lua/acquire-mail-slot.lua',
    import.meta.dirname,
  ),
  rollbackMailSlot: loadLuaScript(
    'lua/rollback-mail-slot.lua',
    import.meta.dirname,
  ),
} as const;
