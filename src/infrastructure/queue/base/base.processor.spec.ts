import { AppLogger } from '@common/logger/logger.service.js';
import { ConfigService } from '@nestjs/config';
import { MailService } from '@infrastructure/mail/mail.service.js';
import { MailProcessor } from '@infrastructure/mail/mail.processor.js';

describe('BaseProcessor worker switch', () => {
  it('does not start consuming jobs when workers are disabled', () => {
    const config = {
      get: vi.fn().mockReturnValue(true),
      getOrThrow: vi.fn().mockReturnValue(false),
    };
    const logger = { log: vi.fn(), error: vi.fn() };
    const mailService = { sendOtpEmail: vi.fn() };
    const processor = new MailProcessor(
      config as unknown as ConfigService,
      logger as unknown as AppLogger,
      mailService as unknown as MailService,
    );
    const worker = {
      name: 'mail',
      on: vi.fn(),
      run: vi.fn().mockResolvedValue(undefined),
    };
    Object.defineProperty(processor, 'worker', { value: worker });

    processor.onApplicationBootstrap();

    expect(config.getOrThrow).toHaveBeenCalledWith('QUEUE_WORKERS_ENABLED');
    expect(worker.run).not.toHaveBeenCalled();
    expect(logger.log).toHaveBeenCalledWith(
      '[mail] workers disabled on this instance',
    );
    expect(mailService.sendOtpEmail).not.toHaveBeenCalled();
  });
});
