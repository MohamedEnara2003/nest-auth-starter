import { DataSource, DataSourceOptions } from 'typeorm';
import { getRawEnvironment } from '../../config/load-env.js';

export const getDataSourceOptions = (
  databaseUrl?: string,
): DataSourceOptions => ({
  type: 'postgres',
  url: databaseUrl ?? getRawEnvironment().DB_URL,
  entities: ['dist/**/*.entity.js'],
  migrations: ['dist/infrastructure/database/migrations/*.js'],
  synchronize: false,
  migrationsRun: false,
  uuidExtension: 'pgcrypto',
  installExtensions: false,
});

export const dataSourceOptions: DataSourceOptions = getDataSourceOptions();

const dataSource = new DataSource(dataSourceOptions);
export default dataSource;
