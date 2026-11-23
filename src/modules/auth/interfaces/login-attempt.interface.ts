export interface LoginAttemptResult {
  locked: boolean;
  lockRemainingMs: number;
  failures: number;
}
