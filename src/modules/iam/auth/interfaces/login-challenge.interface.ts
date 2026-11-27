export interface LoginChallengeState {
  userId: string;
  userAgentHash: string;
  issuedAt: string;
}

export interface ClaimedLoginChallenge {
  claimId: string;
  state: LoginChallengeState;
}

export interface CreatedLoginChallenge {
  challengeId: string;
  expiresAt: Date;
}
