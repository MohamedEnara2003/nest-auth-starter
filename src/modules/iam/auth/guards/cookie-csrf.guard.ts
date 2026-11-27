import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyRequest } from 'fastify';
import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import {
  OAUTH_HANDOFF_COOKIE_NAME,
  OAUTH_HANDOFF_SECURE_COOKIE_NAME,
  OAUTH_TX_COOKIE_NAME,
  OAUTH_TX_SECURE_COOKIE_NAME,
  SIGNUP_TOKEN_COOKIE_NAME,
} from '@infrastructure/cookies/cookie.constants.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const OAUTH_LINK_START_PATTERN = /\/users\/me\/oauth\/[^/]+\/link\/start$/;

@Injectable()
export class CookieCsrfGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (SAFE_METHODS.has(request.method.toUpperCase())) return true;

    const refreshCookieName = this.config.getOrThrow<string>('COOKIE_NAME');
    const hasCookieAuth =
      request.cookies?.[refreshCookieName] !== undefined ||
      request.cookies?.[SIGNUP_TOKEN_COOKIE_NAME] !== undefined ||
      request.cookies?.[OAUTH_TX_COOKIE_NAME] !== undefined ||
      request.cookies?.[OAUTH_TX_SECURE_COOKIE_NAME] !== undefined ||
      request.cookies?.[OAUTH_HANDOFF_COOKIE_NAME] !== undefined ||
      request.cookies?.[OAUTH_HANDOFF_SECURE_COOKIE_NAME] !== undefined;
    if (!hasCookieAuth && !this.setsAuthCookie(request.method, request.url)) {
      return true;
    }

    const origin = request.headers.origin;
    // Strict policy: every cookie-setting or cookie-authenticated mutation
    // must carry an allow-listed Origin. Non-browser clients (curl, Postman,
    // mobile, S2S) must send it explicitly.
    if (
      typeof origin !== 'string' ||
      !this.allowedOrigins().has(this.normalizeOrigin(origin))
    ) {
      throw AppException.forbidden(ErrorCode.AUTH_ORIGIN_REQUIRED);
    }
    return true;
  }

  private setsAuthCookie(method: string, requestUrl: string): boolean {
    if (method.toUpperCase() !== 'POST') return false;
    const pathname = new URL(requestUrl, 'http://localhost').pathname;
    if (OAUTH_LINK_START_PATTERN.test(pathname)) return true;
    return [
      '/auth/login',
      '/auth/login/verify',
      '/auth/login/recovery',
      '/auth/signup/verify',
      '/auth/refresh',
      '/auth/oauth/exchange',
    ].some((route) => pathname.endsWith(route));
  }

  private allowedOrigins(): ReadonlySet<string> {
    const configuredOrigins = this.config.getOrThrow<string>('CORS_ORIGINS');
    const origins = [
      this.config.getOrThrow<string>('APP_URL'),
      ...configuredOrigins.split(','),
    ]
      .map((origin) => this.normalizeOrigin(origin.trim()))
      .filter(Boolean);
    return new Set(origins);
  }

  private normalizeOrigin(origin: string): string {
    try {
      return new URL(origin).origin;
    } catch {
      return '';
    }
  }
}
