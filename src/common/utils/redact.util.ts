const SENSITIVE_KEY_PARTS = [
  'token',
  'hash',
  'secret',
  'password',
  'cookie',
  'authorization',
  'pepper',
  'otp',
  'otpauth',
  'qrcode',
  'recoverycode',
  'recoverycodes',
  'codeverifier',
  'nonce',
  'handoff',
  'oauthcode',
  'creditcard',
  'ssn',
];

/**
 * Short words are only sensitive as exact or compound names, so ordinary
 * fields such as `statusCode` or `kid` are not redacted.
 */
const SENSITIVE_KEY_NAMES = [
  'otpcode',
  'verificationcode',
  'apikey',
  'privatekey',
  'secretkey',
];

const SAFE_KEY_NAMES = new Set(['statuscode', 'errorcode', 'kid', 'keyid']);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (SAFE_KEY_NAMES.has(normalized)) return false;
  if (SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part))) {
    return true;
  }
  return SENSITIVE_KEY_NAMES.some(
    (name) => normalized === name || normalized.endsWith(name),
  );
}

export function redactString(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer ***REDACTED***')
    .replace(
      /\b(token|password|id_token|access_token|refresh_token|code_verifier|code|state|nonce)\s*=\s*([^\s,;&"'#]+)/gi,
      '$1=***REDACTED***',
    )
    .replace(/\botpauth:\/\/[^\s"']+/gi, 'otpauth://***REDACTED***')
    .replace(
      /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      '***REDACTED***',
    );
}

export function redactValue(obj: unknown, seen = new WeakSet<object>()): unknown {
  if (obj === null || obj === undefined) {
    return obj;
  }
  if (typeof obj === 'string') {
    return redactString(obj);
  }
  if (obj instanceof Date) {
    return obj.toISOString();
  }
  if (Buffer.isBuffer(obj)) {
    return '***REDACTED_BUFFER***';
  }
  if (typeof obj !== 'object') {
    return obj;
  }
  if (seen.has(obj)) {
    return '[Circular]';
  }
  seen.add(obj);
  if (Array.isArray(obj)) {
    return obj.map((item) => redactValue(item, seen));
  }
  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (isSensitiveKey(key)) {
      redacted[key] = '***REDACTED***';
    } else {
      redacted[key] = redactValue(value, seen);
    }
  }
  return redacted;
}
