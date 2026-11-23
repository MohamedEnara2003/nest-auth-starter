export interface RequestContext {
  /** Always server-generated via randomUUID(); written to X-Request-Id and audit records. */
  requestId: string;
  /** Optional valid client-supplied X-Request-Id UUID for log correlation only. */
  clientRequestId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  deviceId: string | null;
  /** True only inside a cloned nested CLS scope created by TransactionService.runInTransaction. */
  inTransaction?: boolean;
}
