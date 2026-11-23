export interface LogContext {
  requestId?: string;
  actorId?: string;
  targetId?: string;
  role?: string;
  outcome?: 'success' | 'failure' | 'error';
  [key: string]: unknown;
}

export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'verbose';

export interface AppLoggerOptions {
  level?: LogLevel;
  filePath?: string;
}
