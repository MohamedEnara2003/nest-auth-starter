import {
  Inject,
  Injectable,
  LoggerService,
  Optional,
  Scope,
} from '@nestjs/common';
import { INQUIRER } from '@nestjs/core';
import { redactString, redactValue } from '../utils/redact.util.js';
import { LogFileWriter } from './log-file-writer.service.js';

export const APP_LOGGER_OPTIONS = Symbol('APP_LOGGER_OPTIONS');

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

@Injectable({ scope: Scope.TRANSIENT })
export class AppLogger implements LoggerService {
  private context?: string;
  private readonly logLevel: LogLevel;

  constructor(
    @Optional() @Inject(INQUIRER) context?: string | object,
    @Optional()
    @Inject(APP_LOGGER_OPTIONS)
    options: AppLoggerOptions = {},
    @Optional() private readonly fileWriter?: LogFileWriter,
  ) {
    this.context =
      typeof context === 'string'
        ? context
        : context?.constructor?.name;
    this.logLevel = options.level ?? 'info';
  }

  setContext(context: string): void {
    this.context = context;
  }

  private shouldLog(
    level: 'error' | 'warn' | 'info' | 'debug' | 'verbose',
  ): boolean {
    const levels = ['error', 'warn', 'info', 'debug', 'verbose'];
    return levels.indexOf(level) <= levels.indexOf(this.logLevel);
  }

  private formatMessage(
    level: string,
    message: string,
    context?: LogContext,
  ): string {
    const timestamp = new Date().toISOString();
    const redactedContext = redactValue(context);
    const logEntry = {
      timestamp,
      level,
      context: this.context,
      message: redactString(message),
      ...(redactedContext as Record<string, unknown>),
    };
    return JSON.stringify(logEntry);
  }

  private write(
    level: 'error' | 'warn' | 'info' | 'debug' | 'verbose',
    message: string,
    context?: LogContext,
  ): void {
    if (!this.shouldLog(level)) return;

    const formatted = this.formatMessage(level, message, context);

    switch (level) {
      case 'error':
        process.stderr.write(formatted + '\n');
        break;
      case 'warn':
        process.stderr.write(formatted + '\n');
        break;
      default:
        process.stdout.write(formatted + '\n');
    }

    this.fileWriter?.write(formatted);
  }

  error(message: string, trace?: string, context?: LogContext): void {
    this.write('error', message, { ...context, trace });
  }

  warn(message: string, context?: LogContext): void {
    this.write('warn', message, context);
  }

  log(message: string, context?: LogContext): void {
    this.write('info', message, context);
  }

  debug(message: string, context?: LogContext): void {
    this.write('debug', message, context);
  }

  verbose(message: string, context?: LogContext): void {
    this.write('verbose', message, context);
  }

  securityEvent(
    event: string,
    context: LogContext,
    level: 'error' | 'warn' | 'info' = 'info',
  ): void {
    this.write(level, `Security event: ${event}`, { ...context, event });
  }

  authEvent(event: string, context: LogContext): void {
    this.write('info', `Auth event: ${event}`, { ...context, event });
  }

  mailEvent(event: string, context: LogContext): void {
    this.write('info', `Mail event: ${event}`, { ...context, event });
  }
}

