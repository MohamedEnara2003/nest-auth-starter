import type { SupportedLanguage } from '@common/types/i18n.type.js';
import type { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';

export type OAuthTxMode = 'login' | 'link';

export interface VerifiedOidcProfile {
  provider: OAuthProvider;
  providerSubject: string;
  email: string;
  displayName: string | null;
  locale: SupportedLanguage;
}

export interface OAuthTxState {
  provider: OAuthProvider;
  mode: OAuthTxMode;
  userId?: string;
  codeVerifier: string;
  nonce: string;
  bindingHash: string;
  issuedAt: string;
}

export interface ClaimedOAuthTxState {
  claimId: string;
  state: OAuthTxState;
}

export interface OAuthHandoffState {
  userId: string;
  provider: OAuthProvider;
  bindingHash: string;
  uaHash: string;
  issuedAt: string;
}

export interface ClaimedOAuthHandoff {
  claimId: string;
  handoff: OAuthHandoffState;
}

export interface LinkedAccountView {
  provider: OAuthProvider;
  providerEmail: string | null;
  linkedAt: Date;
  lastLoginAt: Date | null;
}

export interface GoogleOidcClientOptions {
  issuerUrl?: string;
  allowInsecureRequests?: boolean;
  discoveryCacheTtlMs?: number;
}
