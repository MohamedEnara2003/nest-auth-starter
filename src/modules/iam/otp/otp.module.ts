import { Module } from '@nestjs/common';
import { OtpService } from './otp.service.js';
import { CryptoModule } from '@infrastructure/crypto/crypto.module.js';
import { MailModule } from '@infrastructure/mail/mail.module.js';

@Module({
  imports: [CryptoModule, MailModule],
  controllers: [],
  providers: [OtpService],
  exports: [OtpService],
})
export class OtpModule {}
