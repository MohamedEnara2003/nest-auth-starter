import { API_PREFIX } from '@common/constants/api.constants.js';

export const SIGNUP_TOKEN_COOKIE_NAME = '__Host-signup_token';
export const SIGNUP_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_COOKIE_PATH = '/';

export const OAUTH_TX_COOKIE_NAME = 'oauth_tx';
export const OAUTH_TX_SECURE_COOKIE_NAME = '__Secure-oauth_tx';
export const OAUTH_TX_COOKIE_PATH = `/${API_PREFIX}/auth/oauth`;

export const OAUTH_HANDOFF_COOKIE_NAME = 'oauth_handoff';
export const OAUTH_HANDOFF_SECURE_COOKIE_NAME = '__Secure-oauth_handoff';
export const OAUTH_HANDOFF_COOKIE_PATH = `/${API_PREFIX}/auth/oauth/exchange`;
