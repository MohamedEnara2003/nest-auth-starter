export const SWAGGER_UI_PATH = 'docs';
export const SWAGGER_JSON_PATH = 'openapi.json';
export const SWAGGER_YAML_PATH = 'openapi.yaml';

export const SWAGGER_BEARER_AUTH = 'bearer';
export const SWAGGER_REFRESH_COOKIE_AUTH = 'refresh-cookie';
export const SWAGGER_SIGNUP_COOKIE_AUTH = 'signup-cookie';
export const SWAGGER_OAUTH_TX_COOKIE_AUTH = 'oauth-tx-cookie';
export const SWAGGER_OAUTH_HANDOFF_COOKIE_AUTH = 'oauth-handoff-cookie';

export const SWAGGER_TAGS = {
  AUTH: 'Auth',
  USERS: 'Users',
  SESSIONS: 'Sessions',
  ADMIN_AUTH_AUDIT: 'Admin - auth-audit',
  HEALTH: 'Health',
} as const;
