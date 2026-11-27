import type { INestApplicationContext } from '@nestjs/common';
import { AuthAuditListener } from '@modules/iam/auth-audit/listeners/auth-audit.listener.js';

export async function flushAuditEvents(
  app: INestApplicationContext,
): Promise<void> {
  const listener = app.get(AuthAuditListener);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await listener.flush();
}
