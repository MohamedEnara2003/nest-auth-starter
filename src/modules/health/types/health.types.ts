// health.types.ts
export enum HealthStatus {
  OK = 'ok',
  DEGRADED = 'degraded',
}

export type DependencyStatus = 'up' | 'down' | 'not_configured';

export interface ReadinessResponse {
  status: HealthStatus;
  checks: {
    database: DependencyStatus;
    redis: DependencyStatus;
  };
}