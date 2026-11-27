import { Injectable } from '@nestjs/common';
import { isIP } from 'node:net';
import { RequestContextService } from '@common/context/request-context.service.js';
import { PepperService } from '@infrastructure/crypto/services/pepper.service.js';
import { HashPurpose } from '@infrastructure/crypto/types/hashed-data.types.js';
import {
  AUDIT_DEVICE_ID_MAX_LENGTH,
  AUDIT_FAILURE_REASON_MAX_LENGTH,
  AUDIT_USER_AGENT_MAX_LENGTH,
} from '../constants/audit.constants.js';
import type { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';
import { AuthAuditSeverity } from '../enums/auth-audit-severity.enum.js';
import type {
  AppendAuthAuditLogInput,
  RecordAuditEventParams,
} from '../interfaces/auth-audit.interface.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class AuditContextEnricher {
  constructor(
    private readonly requestContext: RequestContextService,
    private readonly pepperService: PepperService,
  ) {}

  enrich<T extends AuthAuditEventType>(
    params: RecordAuditEventParams<T>,
    sanitizedMetadata: Record<string, unknown>,
  ): AppendAuthAuditLogInput {
    const ctx = params.context ?? this.requestContext.get();
    const userId = params.userId ?? null;
    const actorId =
      params.actorId && params.actorId !== userId ? params.actorId : null;

    const rawRequestId =
      params.requestId !== undefined
        ? params.requestId
        : (ctx?.requestId ?? null);
    const requestId =
      typeof rawRequestId === 'string' && UUID_PATTERN.test(rawRequestId)
        ? rawRequestId
        : null;

    const rawIp =
      params.ipAddress !== undefined
        ? params.ipAddress
        : (ctx?.ipAddress ?? null);
    const ipAddress =
      typeof rawIp === 'string' && isIP(rawIp.trim()) !== 0
        ? rawIp.trim()
        : null;

    const rawUserAgent =
      params.userAgent !== undefined
        ? params.userAgent
        : (ctx?.userAgent ?? null);
    const userAgent = this.normalizeBoundedString(
      rawUserAgent,
      AUDIT_USER_AGENT_MAX_LENGTH,
    );

    const rawDeviceId =
      params.deviceId !== undefined ? params.deviceId : (ctx?.deviceId ?? null);
    const deviceId = this.normalizeBoundedString(
      rawDeviceId,
      AUDIT_DEVICE_ID_MAX_LENGTH,
    );

    const failureReason = this.normalizeBoundedString(
      params.failureReason ?? null,
      AUDIT_FAILURE_REASON_MAX_LENGTH,
    );

    let identifierHash: Buffer | null = null;
    let pepperVersion: number | null = null;
    if (typeof params.identifier === 'string') {
      const normalizedIdentifier = params.identifier.trim().toLowerCase();
      if (normalizedIdentifier.length > 0) {
        const hashed = this.pepperService.hash(
          HashPurpose.AUDIT_IDENTIFIER,
          normalizedIdentifier,
        );
        identifierHash = hashed.hash;
        pepperVersion = hashed.version;
      }
    }

    return {
      eventType: params.eventType,
      outcome: params.outcome,
      severity: params.severity ?? AuthAuditSeverity.INFO,
      userId,
      actorId,
      sessionId: params.sessionId ?? null,
      requestId,
      ipAddress,
      userAgent,
      deviceId,
      identifierHash,
      pepperVersion,
      failureReason,
      metadata: sanitizedMetadata,
    };
  }

  private normalizeBoundedString(
    raw: string | null | undefined,
    maxLength: number,
  ): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    return trimmed.slice(0, maxLength);
  }
}
