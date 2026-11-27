import { Injectable } from '@nestjs/common';
import { AppLogger } from '@common/logger/logger.service.js';
import { isSensitiveKey, redactString } from '@common/utils/redact.util.js';
import {
  AUDIT_METADATA_MAX_BYTES,
  AUDIT_METADATA_MAX_DEPTH,
} from '../constants/audit.constants.js';
import type { AuthAuditEventType } from '../enums/auth-audit-event-type.enum.js';

@Injectable()
export class AuditMetadataSanitizer {
  constructor(private readonly logger: AppLogger) {}

  sanitize(
    metadata: Record<string, unknown> | undefined,
    eventType?: AuthAuditEventType,
  ): Record<string, unknown> {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      return {};
    }

    const sanitized = this.sanitizeObject(metadata, 1);
    const serialized = JSON.stringify(sanitized);
    const byteLength = Buffer.byteLength(serialized, 'utf8');

    if (byteLength > AUDIT_METADATA_MAX_BYTES) {
      this.logger.warn('Audit metadata truncated due to size cap', {
        event: 'audit.metadata_truncated',
        eventType,
        byteLength,
        maxBytes: AUDIT_METADATA_MAX_BYTES,
      });
      return { truncated: true };
    }

    return sanitized;
  }

  private sanitizeObject(
    obj: Record<string, unknown>,
    depth: number,
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (isSensitiveKey(key)) {
        continue;
      }
      const clean = this.sanitizeValue(value, depth);
      if (clean !== undefined) {
        result[key] = clean;
      }
    }
    return result;
  }

  private sanitizeValue(value: unknown, depth: number): unknown {
    if (value === null) return null;
    if (value === undefined) return undefined;

    if (typeof value === 'string') {
      return redactString(value);
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : undefined;
    }
    if (value instanceof Date) {
      return Number.isFinite(value.getTime()) ? value.toISOString() : undefined;
    }
    if (typeof value !== 'object') {
      // Strip functions, symbols, bigints
      return undefined;
    }

    if (depth >= AUDIT_METADATA_MAX_DEPTH) {
      return undefined;
    }

    if (Array.isArray(value)) {
      const items: unknown[] = [];
      for (const item of value) {
        const cleanItem = this.sanitizeValue(item, depth + 1);
        if (cleanItem !== undefined) {
          items.push(cleanItem);
        }
      }
      return items;
    }

    return this.sanitizeObject(value as Record<string, unknown>, depth + 1);
  }
}
