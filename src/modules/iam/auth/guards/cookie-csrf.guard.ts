import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { REQUIRE_ORIGIN_CSRF_KEY } from '@common/swagger/api-envelope.decorator.js';
import {
  DEFAULT_COOKIE_PREFIX,
  resolveOAuthHandoffCookieName,
  resolveOAuthTxCookieName,
  SIGNUP_TOKEN_COOKIE_NAME,
} from '@infrastructure/cookies/cookie.constants.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class CookieCsrfGuard implements CanActivate {
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly authCookieNames: readonly string[];

  constructor(
    private readonly config: ConfigService,
    private readonly reflector: Reflector,
  ) {
    const configuredOrigins = this.config.getOrThrow<string>('CORS_ORIGINS');
    this.allowedOrigins = new Set(
      [
        this.config.getOrThrow<string>('APP_URL'),
        ...configuredOrigins.split(','),
      ]
        .map((origin) => this.normalizeOrigin(origin.trim()))
        .filter((origin): origin is string => origin.length > 0),
    );
    const prefix = this.config.get<string>(
      'COOKIE_PREFIX',
      DEFAULT_COOKIE_PREFIX,
    );
    this.authCookieNames = [
      this.config.getOrThrow<string>('COOKIE_NAME'),
      SIGNUP_TOKEN_COOKIE_NAME,
      resolveOAuthTxCookieName(prefix, false),
      resolveOAuthTxCookieName(prefix, true),
      resolveOAuthHandoffCookieName(prefix, false),
      resolveOAuthHandoffCookieName(prefix, true),
    ];
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (SAFE_METHODS.has(request.method.toUpperCase())) return true;

    const hasCookieAuth = this.authCookieNames.some(
      (name) => request.cookies?.[name] !== undefined,
    );
    const requiresOrigin = this.reflector.getAllAndOverride<boolean>(
      REQUIRE_ORIGIN_CSRF_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!hasCookieAuth && requiresOrigin !== true) {
      return true;
    }

    const origin = request.headers.origin;
    // Strict policy: every cookie-setting or cookie-authenticated mutation
    // must carry an allow-listed Origin. Non-browser clients (curl, Postman,
    // mobile, S2S) must send it explicitly.
    if (
      typeof origin !== 'string' ||
      !this.allowedOrigins.has(this.normalizeOrigin(origin))
    ) {
      throw AppException.forbidden(ErrorCode.AUTH_ORIGIN_REQUIRED);
    }
    return true;
  }

  private normalizeOrigin(origin: string): string {
    try {
      return new URL(origin).origin;
    } catch {
      return '';
    }
  }
}
