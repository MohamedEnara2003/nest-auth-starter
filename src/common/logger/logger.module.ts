import { Module, Scope } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_LOGGER_OPTIONS, AppLogger } from './logger.service.js';
import type { AppLoggerOptions } from './logger.types.js';
import { LogFileWriter } from './log-file-writer.service.js';

@Module({
  providers: [
    {
      provide: APP_LOGGER_OPTIONS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): AppLoggerOptions => ({
          level: config.getOrThrow('LOG_LEVEL'),
          filePath:
            config.getOrThrow<string>('NODE_ENV') === 'production'
              ? config.get<string>('LOG_FILE_PATH')
              : undefined,
        }),
    },
    {
      provide: LogFileWriter,
      inject: [APP_LOGGER_OPTIONS],
      useFactory: (options: AppLoggerOptions) => new LogFileWriter(options),
    },
    { provide: AppLogger, useClass: AppLogger, scope: Scope.TRANSIENT },
  ],
  exports: [AppLogger],
})
export class LoggerModule {}