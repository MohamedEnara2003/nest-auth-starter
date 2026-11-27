import {
  OAUTH_HANDOFF_COOKIE_NAME,
  OAUTH_HANDOFF_COOKIE_PATH,
  OAUTH_HANDOFF_SECURE_COOKIE_NAME,
  OAUTH_TX_COOKIE_NAME,
  OAUTH_TX_COOKIE_PATH,
  OAUTH_TX_SECURE_COOKIE_NAME,
} from '@infrastructure/cookies/cookie.constants.js';

export const GOOGLE_OIDC_ISSUER_URL = 'https://accounts.google.com';
export const OAUTH_DISCOVERY_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const GOOGLE_OIDC_SCOPES = 'openid email profile';
export const GOOGLE_OIDC_PROMPT = 'select_account';
export const GOOGLE_OIDC_CLIENT_OPTIONS = Symbol('GOOGLE_OIDC_CLIENT_OPTIONS');

export const OAUTH_COOKIES = {
  txName: OAUTH_TX_COOKIE_NAME,
  txSecureName: OAUTH_TX_SECURE_COOKIE_NAME,
  txPath: OAUTH_TX_COOKIE_PATH,
  handoffName: OAUTH_HANDOFF_COOKIE_NAME,
  handoffSecureName: OAUTH_HANDOFF_SECURE_COOKIE_NAME,
  handoffPath: OAUTH_HANDOFF_COOKIE_PATH,
} as const;

export const OAUTH_CALLBACK_ERROR_CODES = [
  'access_denied',
  'state_invalid',
  'email_unverified',
  'email_missing',
  'account_link_required',
  'account_unavailable',
  'account_suspended',
  'provider_unavailable',
  'failed',
] as const;

export type OAuthCallbackErrorCode =
  (typeof OAUTH_CALLBACK_ERROR_CODES)[number];
