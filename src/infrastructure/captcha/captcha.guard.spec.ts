import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { REQUIRE_CAPTCHA_KEY } from '@common/decorators/require-captcha.decorator.js';
import type { FastifyRequest } from 'fastify';
import type { ICaptchaVerifier } from './captcha-verifier.interface.js';
import { CaptchaGuard } from './captcha.guard.js';

describe('CaptchaGuard', () => {
  const handler = () => undefined;
  const controller = class TestController {};

  afterEach(() => {
    Reflect.deleteMetadata(REQUIRE_CAPTCHA_KEY, handler);
  });

  function createContext(body: unknown): ExecutionContext {
    return {
      getHandler: () => handler,
      getClass: () => controller,
      switchToHttp: () => ({
        getRequest: () =>
          ({ body, ip: '203.0.113.10' }) as FastifyRequest,
      }),
    } as unknown as ExecutionContext;
  }

  it('does not verify routes without RequireCaptcha metadata', async () => {
    const verifier: ICaptchaVerifier = { verify: vi.fn() };
    const guard = new CaptchaGuard(new Reflector(), verifier);

    await expect(guard.canActivate(createContext({}))).resolves.toBe(true);
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('rejects a missing token when CAPTCHA is required', async () => {
    Reflect.defineMetadata(REQUIRE_CAPTCHA_KEY, true, handler);
    const verifier: ICaptchaVerifier = {
      verify: vi.fn().mockResolvedValue(false),
    };
    const guard = new CaptchaGuard(new Reflector(), verifier);

    await expect(guard.canActivate(createContext({}))).rejects.toMatchObject({
      status: 403,
    });
    expect(verifier.verify).toHaveBeenCalledWith(
      undefined,
      '203.0.113.10',
    );
  });

  it('passes the supplied Turnstile token and client IP to the verifier', async () => {
    Reflect.defineMetadata(REQUIRE_CAPTCHA_KEY, true, handler);
    const verifier: ICaptchaVerifier = {
      verify: vi.fn().mockResolvedValue(true),
    };
    const guard = new CaptchaGuard(new Reflector(), verifier);

    await expect(
      guard.canActivate(
        createContext({ 'cf-turnstile-response': 'turnstile-token' }),
      ),
    ).resolves.toBe(true);
    expect(verifier.verify).toHaveBeenCalledWith(
      'turnstile-token',
      '203.0.113.10',
    );
  });
});
