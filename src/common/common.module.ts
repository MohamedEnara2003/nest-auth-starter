import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { ClsModule } from 'nestjs-cls';
import { RequestContextService } from './context/request-context.service.js';
import { AllExceptionFilter } from './filters/all-exception.filter.js';
import { RolesGuard } from './guards/roles.guard.js';
import { AppI18nModule } from './i18n/i18n.module.js';
import { InterceptorsModule } from './interceptors/interceptors.module.js';
import { LoggerModule } from './logger/logger.module.js';
import { CustomValidationPipe } from './pipes/custom-validation.pipe.js';

@Global()
@Module({
  imports: [
    ClsModule.forRoot({
      global: true,
      middleware: { mount: false },
      guard: { mount: false },
      interceptor: { mount: false },
    }),
    AppI18nModule,
    LoggerModule,
    InterceptorsModule,
  ],
  exports: [
    ClsModule,
    RequestContextService,
    RolesGuard,
    AppI18nModule,
    LoggerModule,
    InterceptorsModule,
  ],
  providers: [
    RequestContextService,
    RolesGuard,
    { provide: APP_FILTER, useClass: AllExceptionFilter },
    { provide: APP_PIPE, useClass: CustomValidationPipe },
  ],
})
export class CommonModule {}