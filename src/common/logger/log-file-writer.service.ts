import { Injectable, OnModuleDestroy } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppLoggerOptions } from './logger.service.js';

@Injectable()
export class LogFileWriter implements OnModuleDestroy {
  private readonly stream?: fs.WriteStream;
  private streamError?: Error;

  constructor(options: AppLoggerOptions = {}) {
    if (options.filePath) {
      const logDirectory = path.dirname(options.filePath);
      if (!fs.existsSync(logDirectory)) {
        fs.mkdirSync(logDirectory, { recursive: true });
      }
      this.stream = fs.createWriteStream(options.filePath, { flags: 'a' });
      this.stream.on('error', (error: Error) => {
        this.streamError = error;
      });
    }
  }

  write(formatted: string): void {
    if (this.streamError) {
      throw this.streamError;
    }
    this.stream?.write(`${formatted}\n`);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.streamError) {
      throw this.streamError;
    }
    const stream = this.stream;
    if (!stream) return;

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        stream.removeListener('error', onError);
        reject(error);
      };
      stream.once('error', onError);
      stream.end(() => {
        stream.removeListener('error', onError);
        resolve();
      });
    });
  }
}
