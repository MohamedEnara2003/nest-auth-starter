export interface IssuedAccessToken {
  token: string;
  jti: string;
  expiresAt: Date;
}

export interface IssuedSession {
  sessionId: string;
  sessionExpiresAt: Date;
  refreshToken: string;
  accessToken: IssuedAccessToken;
}

export interface SessionTokenResult {
  accessToken: string;
  expiresAt: Date;
  expiresInSeconds: number;
}

export interface SessionFinalizationHooks {
  beforeActivation?: () => Promise<void>;
  afterActivation?: () => Promise<void>;
  afterCookie?: () => Promise<void>;
}
