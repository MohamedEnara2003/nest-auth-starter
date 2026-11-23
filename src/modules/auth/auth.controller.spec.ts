import type { FastifyReply } from 'fastify';
import { DeviceTypeEnum } from '@common/enums/device.enum.js';
import { AuthService } from './auth.service.js';
import { AuthController } from './auth.controller.js';

describe('AuthController signup endpoints', () => {
  let controller: AuthController;
  let signupStart: ReturnType<typeof vi.fn>;
  let signupVerify: ReturnType<typeof vi.fn>;
  let signupResend: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    signupStart = vi.fn();
    signupVerify = vi.fn();
    signupResend = vi.fn();
    controller = new AuthController({
      signupStart,
      signupVerify,
      signupResend,
    } as unknown as AuthService);
  });

  it('delegates signup start and returns the OTP request result', async () => {
    const result = { status: 'sent' as const, cooldownMs: 60_000 };
    signupStart.mockResolvedValue(result);

    await expect(
      controller.startSignup({ email: 'user@example.com' }),
    ).resolves.toEqual(result);
    expect(signupStart).toHaveBeenCalledWith('user@example.com');
  });

  it('delegates signup verification with the request user-agent and reply', async () => {
    const reply = {} as FastifyReply;
    signupVerify.mockResolvedValue(undefined);

    await expect(
      controller.verifySignup(
        { email: 'user@example.com', code: '123456' },
        {
          deviceId: null,
          ipAddress: '127.0.0.1',
          userAgent: 'test-agent',
          browser: 'Test',
          operatingSystem: 'Test',
          deviceType: DeviceTypeEnum.DESKTOP,
        },
        reply,
      ),
    ).resolves.toBeUndefined();
    expect(signupVerify).toHaveBeenCalledWith(
      'user@example.com',
      '123456',
      'test-agent',
      reply,
    );
  });

  it('delegates signup resend and returns the OTP request result', async () => {
    const result = { status: 'sent' as const, cooldownMs: 30_000 };
    signupResend.mockResolvedValue(result);

    await expect(
      controller.resendSignup({ email: 'user@example.com' }),
    ).resolves.toEqual(result);
    expect(signupResend).toHaveBeenCalledWith('user@example.com');
  });
});
