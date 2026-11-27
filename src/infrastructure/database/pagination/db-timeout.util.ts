import { type EntityManager, QueryFailedError } from 'typeorm';
import { AppException } from '@common/exceptions/app.exception.js';

const POSTGRES_QUERY_CANCELED_SQLSTATE = '57014';
const DEFAULT_DATABASE_TIMEOUT_RETRY_AFTER_MS = 5_000;

export function isPostgresQueryCanceled(error: unknown): boolean {
  if (error instanceof QueryFailedError) {
    const driverError = error.driverError as { code?: unknown } | undefined;
    return driverError?.code === POSTGRES_QUERY_CANCELED_SQLSTATE;
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown; driverError?: { code?: unknown } };
    return (
      record.code === POSTGRES_QUERY_CANCELED_SQLSTATE ||
      record.driverError?.code === POSTGRES_QUERY_CANCELED_SQLSTATE
    );
  }
  return false;
}

export interface RunWithStatementTimeoutOptions<T> {
  timeoutMs?: number;
  entityManager?: EntityManager;
  work: () => Promise<T>;
}

export async function runWithStatementTimeout<T>(
  options: RunWithStatementTimeoutOptions<T>,
): Promise<T> {
  const { timeoutMs, entityManager, work } = options;

  if (timeoutMs === undefined) {
    try {
      return await work();
    } catch (error) {
      if (isPostgresQueryCanceled(error)) {
        throw AppException.databaseTimeout(
          DEFAULT_DATABASE_TIMEOUT_RETRY_AFTER_MS,
        );
      }
      throw error;
    }
  }

  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive integer');
  }

  if (!entityManager?.queryRunner?.isTransactionActive) {
    throw new Error(
      'Pagination timeoutMs requires an active caller transaction (entityManager.queryRunner.isTransactionActive)',
    );
  }

  const rows = (await entityManager.query(
    `SELECT current_setting('statement_timeout') AS "currentTimeout"`,
  )) as Array<{ currentTimeout: string }>;
  const previousTimeout = rows[0]?.currentTimeout ?? '0';

  await entityManager.query(`SELECT set_config('statement_timeout', $1, true)`, [
    String(timeoutMs),
  ]);

  let result: T;
  try {
    result = await work();
  } catch (error) {
    // Do NOT restore statement_timeout on error: PostgreSQL aborts the
    // transaction (25P02), so any further SQL would mask the original error.
    if (isPostgresQueryCanceled(error)) {
      throw AppException.databaseTimeout(
        DEFAULT_DATABASE_TIMEOUT_RETRY_AFTER_MS,
      );
    }
    throw error;
  }

  await entityManager.query(`SELECT set_config('statement_timeout', $1, true)`, [
    previousTimeout,
  ]);
  return result;
}
