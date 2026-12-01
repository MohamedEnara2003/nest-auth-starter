import { Injectable } from '@nestjs/common';
import { AuthStateService } from '@infrastructure/redis/services/auth-state.service.js';
import { AppLogger } from '@common/logger/logger.service.js';

@Injectable()
export class SessionRevocationWriter {
  constructor(
    private readonly authState: AuthStateService,
    private readonly logger: AppLogger,
  ) {}

  async clearActiveMany(sessionIds: readonly string[]): Promise<void> {
    await Promise.all(sessionIds.map((sessionId) => this.deleteActiveWithRetry(sessionId)));
  }

  async revokeMany(sessionIds: readonly string[]): Promise<void> {
    for (let offset = 0; offset < sessionIds.length; offset += 50) {
      const batch = sessionIds.slice(offset, offset + 50);
      await Promise.all(
        batch.map((sessionId) => this.markRevokedWithRetry(sessionId)),
      );
    }
  }

  private async markRevokedWithRetry(sessionId: string): Promise<void> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.authState.markRevoked(sessionId);
        break;
      } catch (error) {
        if (attempt === maxAttempts) {
          this.logger.securityEvent(
            'auth.revocation_fence_failed',
            {
              sessionId,
              attempts: maxAttempts,
              outcome: 'failure',
              reason: error instanceof Error ? error.name : 'unknown',
            },
            'error',
          );
          break;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, 50 * 2 ** (attempt - 1)),
        );
      }
    }

    await this.deleteActiveWithRetry(sessionId);
  }

  private async deleteActiveWithRetry(sessionId: string): Promise<void> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.authState.deleteActive(sessionId);
        return;
      } catch (error) {
        if (attempt === maxAttempts) {
          this.logger.error(
            'Failed to delete revoked session auth state; access will expire naturally',
            error instanceof Error ? error.stack : undefined,
            { sessionId, attempts: maxAttempts },
          );
          return;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, 50 * 2 ** (attempt - 1)),
        );
      }
    }
  }
}
