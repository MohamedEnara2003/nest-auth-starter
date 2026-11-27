

export const enum RequestScriptStatus {
  COOLDOWN = 0,
  SENT = 1,
  RESEND_LIMIT_REACHED = 2,
  LOCKED = 3,
}

export const enum VerifyScriptStatus {
  EXPIRED = 0,
  VALID = 1,
  LOCKED = 2,
  INVALID = 3,
}


