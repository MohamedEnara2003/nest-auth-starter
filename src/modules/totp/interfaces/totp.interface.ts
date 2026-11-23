export interface TotpSetupResult {
  secret: string;
  otpauthUri: string;
  qrCodeDataUrl: string;
  expiresAt: Date;
}

export interface PendingEnrollmentSecret {
  encryptedSecret: Buffer;
  keyVersion: number;
}

export interface PendingEnrollmentClaim extends PendingEnrollmentSecret {
  claimId: string;
  operationId: string;
}
