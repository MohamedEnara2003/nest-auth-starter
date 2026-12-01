import { API_PREFIX } from '@common/constants/api.constants.js';

export const DEFAULT_COOKIE_PREFIX = 'iam';

export const SIGNUP_TOKEN_COOKIE_NAME = '__Host-signup_token';
export const SIGNUP_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_COOKIE_PATH = '/';

export const OAUTH_TX_COOKIE_NAME = 'oauth_tx';
export const OAUTH_TX_SECURE_COOKIE_NAME = '__Secure-oauth_tx';
export const OAUTH_TX_COOKIE_PATH = `/${API_PREFIX}/auth/oauth`;

export const OAUTH_HANDOFF_COOKIE_NAME = 'oauth_handoff';
export const OAUTH_HANDOFF_SECURE_COOKIE_NAME = '__Secure-oauth_handoff';
export const OAUTH_HANDOFF_COOKIE_PATH = `/${API_PREFIX}/auth/oauth/exchange`;

export function resolveOAuthTxCookieName(
  prefix: string,
  secure: boolean,
): string {
  const base =
    prefix === DEFAULT_COOKIE_PREFIX ? OAUTH_TX_COOKIE_NAME : `${prefix}_oauth_tx`;
  return secure ? `__Secure-${base}` : base;
}

export function resolveOAuthHandoffCookieName(
  prefix: string,
  secure: boolean,
): string {
  const base =
    prefix === DEFAULT_COOKIE_PREFIX
      ? OAUTH_HANDOFF_COOKIE_NAME
      : `${prefix}_oauth_handoff`;
  return secure ? `__Secure-${base}` : base;
}
