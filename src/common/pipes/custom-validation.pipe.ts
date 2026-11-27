import { Injectable, ValidationError } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { AppException } from '../../common/exceptions/app.exception.js';

export const VALIDATION_MESSAGE_KEY =
  /^validation\.[A-Za-z0-9_.]+\.(?:invalid|exclusive)$/;

@Injectable()
export class CustomValidationPipe extends ValidationPipe {
  constructor() {
    super({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
      exceptionFactory: (errors: ValidationError[]) => {
        const formattedErrors = errors.map((error) => {
          const messageKey = Object.values(error.constraints ?? {}).find(
            (message) =>
              typeof message === 'string' &&
              VALIDATION_MESSAGE_KEY.test(message),
          );
          const code = messageKey ?? `validation.${error.property}.invalid`;
          return {
            field: error.property,
            message: code,
          };
        });

        return AppException.validationFailed(formattedErrors);
      },
    });
  }
}
