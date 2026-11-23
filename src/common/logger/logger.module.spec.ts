import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AppLogger } from './logger.service.js';
import { LoggerModule } from './logger.module.js';

const configValues: Record<string, unknown> = {
  NODE_ENV: 'production',
  LOG_LEVEL: 'warn',
};

const configService = {
  get: (key: string) => configValues[key],
  getOrThrow: (key: string) => {
    if (!(key in configValues)) throw new Error(`Missing config: ${key}`);
    return configValues[key];
  },
};

@Global()
@Module({
  providers: [{ provide: ConfigService, useValue: configService }],
  exports: [ConfigService],
})
class TestConfigModule {}

describe('LoggerModule configuration', () => {
  it('uses the validated log level and production file path', async () => {
    const directory = fs.mkdtempSync(path.join(tmpdir(), 'auth-logger-'));
    const filePath = path.join(directory, 'application.log');
    configValues.LOG_FILE_PATH = filePath;
    const testingModule = await Test.createTestingModule({
      imports: [TestConfigModule, LoggerModule],
    }).compile();
    const logger = await testingModule.resolve(AppLogger);
    const stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation(((
      _chunk: string | Uint8Array,
    ) => true) as typeof process.stderr.write);
    let moduleClosed = false;
    try {
      logger.log('below configured level');
      logger.error('written to configured file');
      await testingModule.close();
      moduleClosed = true;
      const logContents = fs.readFileSync(filePath, 'utf8');
      expect(logContents).toContain('written to configured file');
      expect(logContents).not.toContain('below configured level');
    } finally {
      if (!moduleClosed) await testingModule.close();
      stderrWrite.mockRestore();
      delete configValues.LOG_FILE_PATH;
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
