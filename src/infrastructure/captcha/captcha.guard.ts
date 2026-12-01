import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppException } from '@common/exceptions/app.exception.js';
import { REQUIRE_CAPTCHA_KEY } from '@common/decorators/require-captcha.decorator.js';
import { normalizeIp } from '@common/utils/ip.util.js';
import type { FastifyRequest } from 'fastify';
import {
  CAPTCHA_VERIFIER,
  type ICaptchaVerifier,
} from './captcha-verifier.interface.js';

const CAPTCHA_FIELD = 'cf-turnstile-response';

@Injectable()
export class CaptchaGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(CAPTCHA_VERIFIER)
    private readonly verifier: ICaptchaVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<boolean>(
      REQUIRE_CAPTCHA_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required) return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const body = request.body;
    const token =
      typeof body === 'object' &&
      body !== null &&
      !Array.isArray(body) &&
      CAPTCHA_FIELD in body &&
      typeof body[CAPTCHA_FIELD] === 'string'
        ? body[CAPTCHA_FIELD]
        : undefined;

    const remoteIp = normalizeIp(request.ip ?? '') || undefined;
    if (!(await this.verifier.verify(token, remoteIp))) {
      throw AppException.forbidden();
    }
    return true;
  }
}
