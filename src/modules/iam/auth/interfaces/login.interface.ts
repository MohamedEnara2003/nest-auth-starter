import type { SessionTokenResult } from './auth-session.interface.js';

export interface LoginChallengeResult {
  requiresVerification: true;
  challengeId: string;
  expiresAt: Date;
}

export type LoginResult = SessionTokenResult | LoginChallengeResult;
