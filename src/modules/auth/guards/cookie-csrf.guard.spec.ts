import { AppException } from '@common/exceptions/app.exception.js';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CookieCsrfGuard } from './cookie-csrf.guard.js';
import {
  OAUTH_HANDOFF_COOKIE_NAME,
  OAUTH_HANDOFF_SECURE_COOKIE_NAME,
  OAUTH_TX_COOKIE_NAME,
  OAUTH_TX_SECURE_COOKIE_NAME,
  SIGNUP_TOKEN_COOKIE_NAME,
} from '@infrastructure/cookies/cookie.constants.js';

describe('CookieCsrfGuard', () => {
  const config = {
    getOrThrow: vi.fn(
      (key: string) =>
        ({
          COOKIE_NAME: 'iam_rt',
          APP_URL: 'https://app.example.test',
          CORS_ORIGINS: 'https://admin.example.test',
        })[key],
    ),
  };
  const guard = new CookieCsrfGuard(config as unknown as ConfigService);

  const makeContext = (
    method: string,
    cookies: Record<string, string> = {},
    origin?: string,
    url = '/api/v1/auth/logout',
  ) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          method,
          url,
          cookies,
          headers: { origin },
        }),
      }),
    }) as unknown as ExecutionContext;

  it('rejects cookie-authenticated mutations with no Origin', () => {
    for (const cookies of [
      { iam_rt: 'refresh' },
      { [SIGNUP_TOKEN_COOKIE_NAME]: 'signup' },
      { [OAUTH_TX_COOKIE_NAME]: 'tx' },
      { [OAUTH_TX_SECURE_COOKIE_NAME]: 'tx-secure' },
      { [OAUTH_HANDOFF_COOKIE_NAME]: 'handoff' },
      { [OAUTH_HANDOFF_SECURE_COOKIE_NAME]: 'handoff-secure' },
    ]) {
      const error = capture(() => guard.canActivate(makeContext('POST', cookies)));

      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).code).toBe(ErrorCode.AUTH_ORIGIN_REQUIRED);
    }
  });

  it('rejects cookie-setting mutations with no Origin', () => {
    for (const url of [
      '/api/v1/auth/login',
      '/api/v1/auth/login/verify',
      '/api/v1/auth/login/recovery',
      '/api/v1/auth/signup/verify',
      '/api/v1/auth/refresh',
      '/api/v1/auth/oauth/exchange',
      '/api/v1/users/me/oauth/google/link/start',
    ]) {
      const error = capture(() =>
        guard.canActivate(makeContext('POST', {}, undefined, url)),
      );

      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).code).toBe(ErrorCode.AUTH_ORIGIN_REQUIRED);
    }
  });

  it('allows an allow-listed Origin from APP_URL or CORS_ORIGINS', () => {
    expect(
      guard.canActivate(
        makeContext(
          'POST',
          { iam_rt: 'refresh' },
          'https://admin.example.test',
        ),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        makeContext('POST', { iam_rt: 'refresh' }, 'https://app.example.test'),
      ),
    ).toBe(true);
  });

  it('rejects a present but disallowed Origin, even without cookies', () => {
    const withCookie = capture(() =>
      guard.canActivate(
        makeContext('POST', { iam_rt: 'refresh' }, 'https://evil.example.test'),
      ),
    );
    const withoutCookie = capture(() =>
      guard.canActivate(
        makeContext(
          'POST',
          {},
          'https://evil.example.test',
          '/api/v1/auth/signup/verify',
        ),
      ),
    );

    for (const error of [withCookie, withoutCookie]) {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).code).toBe(ErrorCode.AUTH_ORIGIN_REQUIRED);
    }
  });

  it('allows safe methods and mutations without cookie authentication', () => {
    expect(guard.canActivate(makeContext('GET', { iam_rt: 'refresh' }))).toBe(
      true,
    );
    expect(guard.canActivate(makeContext('POST'))).toBe(true);
  });
});

function capture(fn: () => unknown): unknown {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}
