import { loadLuaScript } from './lua-script.js';

export const PENDING_STATE_SCRIPTS = {
  claim: loadLuaScript('claim-pending-state.lua'),
  release: loadLuaScript('release-pending-state.lua'),
  consume: loadLuaScript('consume-pending-state.lua'),
} as const;
