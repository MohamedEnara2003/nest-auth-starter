import { NestFactory } from '@nestjs/core';
import { SuperAdminInitializationModule } from './super-admin-initialization.module.js';
import {
  SuperAdminInitializationError,
  SuperAdminInitializer,
} from './super-admin-initializer.service.js';

type AppContext = Awaited<
  ReturnType<typeof NestFactory.createApplicationContext>
>;

interface DriverErrorShape {
  code?: unknown;
  constraint?: unknown;
}

/**
 * سبب فشل آمن للـ logs: بدون message خام (ممكن يحتوي على values أو SQL).
 * بيطبع فقط: نوع الـ error + SQLSTATE + اسم الـ constraint لو موجودين.
 */
function describeFailure(error: unknown): string {
  if (error instanceof SuperAdminInitializationError) {
    return error.message;
  }
  if (!(error instanceof Error)) {
    return 'UnknownError';
  }

  const driverError = (error as { driverError?: DriverErrorShape }).driverError;
  const code = typeof driverError?.code === 'string' ? driverError.code : null;
  const constraint =
    typeof driverError?.constraint === 'string' ? driverError.constraint : null;

  if (code === '23514' && constraint === 'user_sessions_revoked_consistent') {
    return 'Session revocation failed: revoked_at and revoke_reason must be set together.';
  }
  if (code === '23514' && constraint) {
    return `Database check constraint failed: ${constraint}.`;
  }

  const details = [code, constraint].filter(Boolean).join(':');
  return details ? `${error.name} [${details}]` : error.name;
}

async function initializeSuperAdmin(): Promise<void> {
  let context: AppContext | undefined;
  let failed = false;

  try {
    context = await NestFactory.createApplicationContext(
      SuperAdminInitializationModule,
      // يمنع أي query logging/verbose logs من الوصول لـ credentials
      { logger: ['error', 'warn'] },
    );

    const { outcome, userId } = await context
      .get(SuperAdminInitializer)
      .run();

    console.info(
      `Super Admin initialization completed: ${outcome} (user ${userId})`,
    );
  } catch (error) {
    failed = true;
    console.error(
      `Super Admin initialization failed: ${describeFailure(error)}`,
    );
  } finally {
    if (context) {
      try {
        await context.close();
      } catch {
        failed = true;
        console.error('Super Admin initialization context failed to close.');
      }
    }
  }

  if (failed) {
    process.exitCode = 1;
  }
}

await initializeSuperAdmin();