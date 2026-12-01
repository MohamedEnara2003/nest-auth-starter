import { DataSource, DataSourceOptions } from 'typeorm';
import { getRawEnvironment } from '../../config/load-env.js';

export const getDataSourceOptions = (
  databaseUrl?: string,
): DataSourceOptions => {
  const env = getRawEnvironment();
  const poolMax = Number(env.DB_POOL_MAX ?? 20);
  const idleTimeoutMillis = Number(env.DB_IDLE_TIMEOUT_MS ?? 30_000);
  const connectionTimeoutMillis = Number(env.DB_CONNECT_TIMEOUT_MS ?? 5_000);
  return {
    type: 'postgres',
    url: databaseUrl ?? env.DB_URL,
    entities: ['dist/**/*.entity.js'],
    migrations: ['dist/infrastructure/database/migrations/*.js'],
    synchronize: false,
    migrationsRun: false,
    uuidExtension: 'pgcrypto',
    installExtensions: false,
    extra: {
      max: Number.isFinite(poolMax) && poolMax > 0 ? poolMax : 20,
      idleTimeoutMillis:
        Number.isFinite(idleTimeoutMillis) && idleTimeoutMillis > 0
          ? idleTimeoutMillis
          : 30_000,
      connectionTimeoutMillis:
        Number.isFinite(connectionTimeoutMillis) && connectionTimeoutMillis > 0
          ? connectionTimeoutMillis
          : 5_000,
    },
  };
};

export const dataSourceOptions: DataSourceOptions = getDataSourceOptions();

const dataSource = new DataSource(dataSourceOptions);
export default dataSource;
