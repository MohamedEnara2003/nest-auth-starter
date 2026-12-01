import type { AppLogger } from '@common/logger/logger.service.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';
import { AUDIT_METADATA_MAX_BYTES } from '../constants/audit.constants.js';
import { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import type { AuditEventMap } from '../interfaces/auth-audit-event-map.interface.js';
import { AuditMetadataSanitizer } from './audit-metadata-sanitizer.service.js';

describe('AuditMetadataSanitizer', () => {
  const createSanitizer = () => {
    const logger = {
      warn: vi.fn(),
    } as unknown as AppLogger;
    return { sanitizer: new AuditMetadataSanitizer(logger), logger };
  };

  it('preserves all allowlisted AuditEventMap metadata across all 37 AuthAuditEventType values', () => {
    const { sanitizer, logger } = createSanitizer();

    const samples: { [K in AuthAuditEventType]: AuditEventMap[K] } = {
      [AuthAuditEventType.SIGNUP_VERIFIED]: {},
      [AuthAuditEventType.SIGNUP_COMPLETED]: {
        locale: SupportedLanguage.EN,
      },
      [AuthAuditEventType.LOGIN_SUCCESS]: {
        method: 'password',
        evictedSessionCount: 1,
      },
      [AuthAuditEventType.LOGIN_FAILED]: {
        compensatedSessionId: '11111111-1111-4111-8111-111111111111',
      },
      [AuthAuditEventType.LOGIN_LOCKED]: {
        lockRemainingMs: 60_000,
        attemptCount: 5,
      },
      [AuthAuditEventType.LOGIN_CHALLENGE_ISSUED]: {
        primaryMethod: 'oauth',
        provider: 'google',
      },
      [AuthAuditEventType.LOGIN_2FA_VERIFIED]: {
        method: 'totp',
        evictedSessionCount: 0,
      },
      [AuthAuditEventType.LOGIN_RECOVERY_VERIFIED]: {
        method: 'recovery_code',
        remainingCodesCount: 7,
        evictedSessionCount: 0,
      },
      [AuthAuditEventType.OAUTH_SIGNUP_PROVISIONED]: { provider: 'google' },
      [AuthAuditEventType.OAUTH_LOGIN_SUCCESS]: {
        provider: 'google',
        evictedSessionCount: 0,
      },
      [AuthAuditEventType.OAUTH_LOGIN_FAILED]: {
        provider: 'google',
        mode: 'login',
        compensatedSessionId: '22222222-2222-4222-8222-222222222222',
      },
      [AuthAuditEventType.OAUTH_LINKED]: { provider: 'google' },
      [AuthAuditEventType.OAUTH_LINK_FAILED]: { provider: 'google' },
      [AuthAuditEventType.OAUTH_UNLINKED]: {
        provider: 'google',
        revokedSessionCount: 2,
      },
      [AuthAuditEventType.OAUTH_UNLINK_BLOCKED]: { provider: 'google' },
      [AuthAuditEventType.REFRESH_TOKEN_REUSED]: {},
      [AuthAuditEventType.LOGOUT]: {},
      [AuthAuditEventType.SESSION_REVOKED]: { revokeReason: 'logout' },
      [AuthAuditEventType.SESSIONS_REVOKED_ALL]: {
        exceptCurrent: true,
        revokedSessionCount: 3,
      },
      [AuthAuditEventType.PASSWORD_RESET_REQUESTED]: { userFound: true },
      [AuthAuditEventType.PASSWORD_RESET_CONFIRMED]: {
        initialCredentialCreated: false,
        revokedSessionCount: 1,
      },
      [AuthAuditEventType.PASSWORD_CHANGED]: {
        stepUpMethod: 'totp',
        revokedSessionCount: 2,
      },
      [AuthAuditEventType.STEP_UP_VERIFICATION_FAILED]: {
        flow: 'change_password',
      },
      [AuthAuditEventType.STEP_UP_LOCKED]: {
        flow: 'change_password',
        lockSeconds: 900,
      },
      [AuthAuditEventType.TOTP_ENROLLMENT_STARTED]: {},
      [AuthAuditEventType.TOTP_ENABLED]: {},
      [AuthAuditEventType.TOTP_DISABLED]: {
        stepUpMethod: 'recovery_code',
        revokedSessionCount: 2,
      },
      [AuthAuditEventType.TOTP_VERIFICATION_FAILED]: {
        scope: 'user',
        sameStepReplay: false,
      },
      [AuthAuditEventType.TOTP_LOCKED]: { lockSeconds: 900 },
      [AuthAuditEventType.TOTP_CREDENTIAL_MISSING]: { flow: 'password' },
      [AuthAuditEventType.RECOVERY_CODE_FAILED]: {},
      [AuthAuditEventType.RECOVERY_CODE_LOCKED]: { lockSeconds: 900 },
      [AuthAuditEventType.RECOVERY_CODES_REGENERATED]: {},
      [AuthAuditEventType.EMAIL_CHANGE_REQUESTED]: { stepUpMethod: 'none' },
      [AuthAuditEventType.EMAIL_CHANGED]: { revokedSessionCount: 1 },
      [AuthAuditEventType.ACCOUNT_DELETED]: {
        initiator: 'self',
        revokedSessionCount: 4,
      },
      [AuthAuditEventType.ACCOUNT_STATUS_CHANGED]: {
        nextStatus: 'suspended',
        revokedSessionCount: 2,
      },
    };

    const allEvents = Object.values(AuthAuditEventType);
    expect(allEvents).toHaveLength(37);

    for (const eventType of allEvents) {
      const sample = samples[eventType];
      expect(sanitizer.sanitize(sample, eventType)).toEqual(sample);
    }
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('drops sensitive keys, redacts string secrets, strips non-finite/functions, and enforces depth <= 2', () => {
    const { sanitizer } = createSanitizer();
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.sig';

    const result = sanitizer.sanitize({
      accessToken: 'raw-token',
      passwordHash: 'raw-hash',
      recoveryCodes: ['ABCD-EFGH-JKMN-PQRS'],
      note: `Bearer secret-tok ${jwt}`,
      nanVal: Number.NaN,
      infVal: Number.POSITIVE_INFINITY,
      fnVal: () => 'nope',
      undefVal: undefined,
      nested: {
        ok: 'kept',
        secretKey: 'dropped',
        tooDeep: { level3: 'dropped' },
      },
      provider: 'google',
    });

    expect(result).toEqual({
      note: 'Bearer ***REDACTED*** ***REDACTED***',
      nested: {
        ok: 'kept',
      },
      provider: 'google',
    });
  });

  it('allows metadata at exact 3072 UTF-8 byte boundary and truncates metadata exceeding 3072 bytes', () => {
    const { sanitizer, logger } = createSanitizer();

    // {"d":"..."} overhead is 8 bytes
    const exactValue = 'a'.repeat(AUDIT_METADATA_MAX_BYTES - 8);
    const exactResult = sanitizer.sanitize(
      { d: exactValue },
      AuthAuditEventType.LOGIN_SUCCESS,
    );
    expect(Buffer.byteLength(JSON.stringify(exactResult), 'utf8')).toBe(
      AUDIT_METADATA_MAX_BYTES,
    );
    expect(exactResult).toEqual({ d: exactValue });
    expect(logger.warn).not.toHaveBeenCalled();

    const overValue = 'a'.repeat(AUDIT_METADATA_MAX_BYTES - 7);
    const truncated = sanitizer.sanitize(
      { d: overValue },
      AuthAuditEventType.LOGIN_SUCCESS,
    );
    expect(truncated).toEqual({ truncated: true });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('truncated'),
      expect.objectContaining({
        event: 'audit.metadata_truncated',
        eventType: AuthAuditEventType.LOGIN_SUCCESS,
      }),
    );
  });
});
