import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FastifyReply, FastifyRequest } from 'fastify';
import { CookieSerializeOptions } from '@fastify/cookie';
import {
  DEFAULT_COOKIE_PREFIX,
  OAUTH_HANDOFF_COOKIE_PATH,
  OAUTH_TX_COOKIE_PATH,
  REFRESH_COOKIE_PATH,
  resolveOAuthHandoffCookieName,
  resolveOAuthTxCookieName,
  SIGNUP_TOKEN_COOKIE_NAME,
  SIGNUP_TOKEN_TTL_SECONDS,
} from './cookie.constants.js';
import { ICookieService } from './cookie.interface.js';

@Injectable()
export class CookieService implements ICookieService {
  constructor(private readonly configService: ConfigService) {}

  private isSecureCookie(): boolean {
    return (
      this.configService.get<string>('NODE_ENV') === 'production' ||
      this.configService.get<boolean>('COOKIE_SECURE', true)
    );
  }

  private getDefaultOptions(
    overrides: CookieSerializeOptions = {},
  ): CookieSerializeOptions {
    const domain = this.configService.get<string>('COOKIE_DOMAIN');
    const sameSiteEnv = this.configService.get<'lax' | 'strict' | 'none'>(
      'COOKIE_SAME_SITE',
      'lax',
    );
    const defaultOptions: CookieSerializeOptions = {
      httpOnly: true,
      secure: this.isSecureCookie(),
      sameSite: sameSiteEnv,
      path: '/',
      domain,
    };
    return {
      ...defaultOptions,
      ...overrides,
    };
  }

  set(
    res: FastifyReply,
    name: string,
    value: string,
    options?: CookieSerializeOptions,
  ): void {
    const finalOptions = this.getDefaultOptions(options);
    res.setCookie(name, value, finalOptions);
  }

  get(req: FastifyRequest, name: string): string | undefined {
    return req.cookies?.[name];
  }

  clear(
    res: FastifyReply,
    name: string,
    options?: CookieSerializeOptions,
  ): void {
    const finalOptions = this.getDefaultOptions(options);
    res.clearCookie(name, finalOptions);
  }

  setSignupToken(res: FastifyReply, value: string): void {
    res.setCookie(SIGNUP_TOKEN_COOKIE_NAME, value, {
      ...this.signupCookieOptions(),
      maxAge: SIGNUP_TOKEN_TTL_SECONDS,
    });
  }

  clearSignupToken(res: FastifyReply): void {
    res.clearCookie(SIGNUP_TOKEN_COOKIE_NAME, this.signupCookieOptions());
  }

  setOAuthTxCookie(res: FastifyReply, value: string): void {
    const maxAge = this.configService.get<number>(
      'OAUTH_STATE_TTL_SECONDS',
      300,
    );
    res.setCookie(
      this.getOAuthTxCookieName(),
      value,
      this.oauthCookieOptions(OAUTH_TX_COOKIE_PATH, maxAge),
    );
  }

  clearOAuthTxCookie(res: FastifyReply): void {
    res.clearCookie(
      this.getOAuthTxCookieName(),
      this.oauthCookieOptions(OAUTH_TX_COOKIE_PATH),
    );
  }

  getOAuthTxCookie(req: FastifyRequest): string | undefined {
    return this.get(req, this.getOAuthTxCookieName());
  }

  setOAuthHandoffCookie(res: FastifyReply, value: string): void {
    const maxAge = this.configService.get<number>(
      'OAUTH_HANDOFF_TTL_SECONDS',
      60,
    );
    res.setCookie(
      this.getOAuthHandoffCookieName(),
      value,
      this.oauthCookieOptions(OAUTH_HANDOFF_COOKIE_PATH, maxAge),
    );
  }

  clearOAuthHandoffCookie(res: FastifyReply): void {
    res.clearCookie(
      this.getOAuthHandoffCookieName(),
      this.oauthCookieOptions(OAUTH_HANDOFF_COOKIE_PATH),
    );
  }

  getOAuthHandoffCookie(req: FastifyRequest): string | undefined {
    return this.get(req, this.getOAuthHandoffCookieName());
  }

  setRefreshToken(res: FastifyReply, value: string, expiresAt: Date): void {
    const maxAge = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
    if (maxAge <= 0) throw new RangeError('Refresh cookie expiry has elapsed');
    this.set(
      res,
      this.configService.getOrThrow<string>('COOKIE_NAME'),
      value,
      this.refreshCookieOptions(maxAge),
    );
  }

  clearRefreshToken(res: FastifyReply): void {
    this.clear(
      res,
      this.configService.getOrThrow<string>('COOKIE_NAME'),
      this.refreshCookieOptions(),
    );
  }

  private getOAuthTxCookieName(): string {
    const prefix = this.configService.get<string>(
      'COOKIE_PREFIX',
      DEFAULT_COOKIE_PREFIX,
    );
    return resolveOAuthTxCookieName(prefix, this.isSecureCookie());
  }

  private getOAuthHandoffCookieName(): string {
    const prefix = this.configService.get<string>(
      'COOKIE_PREFIX',
      DEFAULT_COOKIE_PREFIX,
    );
    return resolveOAuthHandoffCookieName(prefix, this.isSecureCookie());
  }

  private oauthCookieOptions(
    path: string,
    maxAge?: number,
  ): CookieSerializeOptions {
    const options: CookieSerializeOptions = {
      httpOnly: true,
      secure: this.isSecureCookie(),
      sameSite: 'lax',
      path,
    };
    const domain = this.configService.get<string>('COOKIE_DOMAIN');
    if (domain) options.domain = domain;
    if (maxAge !== undefined) options.maxAge = maxAge;
    return options;
  }

  private refreshCookieOptions(maxAge?: number): CookieSerializeOptions {
    const options: CookieSerializeOptions = {
      httpOnly: true,
      secure: this.isSecureCookie(),
      sameSite: this.configService.get<'lax' | 'strict' | 'none'>(
        'COOKIE_SAME_SITE',
        'lax',
      ),
      path: REFRESH_COOKIE_PATH,
    };
    const domain = this.configService.get<string>('COOKIE_DOMAIN');
    if (domain) options.domain = domain;
    if (maxAge !== undefined) options.maxAge = maxAge;
    return options;
  }

  private signupCookieOptions(): CookieSerializeOptions {
    return {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
    };
  }
}
