import type { DataSource } from 'typeorm';

export async function resetAuditLogs(dataSource: DataSource): Promise<void> {
  const exists = (await dataSource.query(
    `SELECT to_regclass('public.auth_audit_logs') AS table_name`,
  )) as Array<{ table_name: string | null }>;

  if (!exists[0]?.table_name) {
    return;
  }

  await dataSource.transaction(async (em) => {
    await em.query(
      `SELECT set_config('app.audit_retention_prune', 'on', true)`,
    );
    await em.query(`DELETE FROM "auth_audit_logs"`);
  });
}
