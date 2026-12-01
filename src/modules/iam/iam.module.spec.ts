import 'reflect-metadata';
import { generateKeyPairSync } from 'node:crypto';
import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { getRawEnvironment } from '@config/load-env.js';

describe('IamModule metadata', () => {
  it('aggregates all IAM submodules and re-exports only AuthModule and UsersModule', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const environment = {
      APP_URL: 'http://localhost:3000',
      DB_URL: 'postgresql://test:test@localhost:5432/iam_module_test',
      JWT_ISSUER: 'test-issuer',
      JWT_AUDIENCE: 'test-audience',
      JWT_PRIVATE_KEY_PEM: privateKey
        .export({ type: 'pkcs8', format: 'pem' })
        .toString(),
      JWT_PUBLIC_KEY_PEM: publicKey
        .export({ type: 'spki', format: 'pem' })
        .toString(),
      JWT_KID: 'iam-test-kid',
      JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
      HMAC_PEPPERS: JSON.stringify({
        1: 'test-hmac-pepper-with-at-least-32-characters',
      }),
      REDIS_KEY_SECRET: 'test-redis-key-secret-with-at-least-32-characters',
      TOTP_ENCRYPTION_KEYS: JSON.stringify({
        1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      }),
      COOKIE_SECRET: 'test-cookie-secret-with-at-least-32-characters',
      MAIL_FROM_ADDRESS: 'no-reply@example.test',
      MAIL_PROVIDER: 'console',
    } satisfies Record<string, string>;

    const processEnvironment = getRawEnvironment();
    const originalEnvironment = Object.fromEntries(
      Object.keys(environment).map((key) => [key, processEnvironment[key]]),
    );
    Object.assign(processEnvironment, environment);

    try {
      const [
        { IamModule },
        { AuthAuditModule },
        { AuthModule },
        { CredentialsModule },
        { OAuthModule },
        { OtpModule },
        { SessionsModule },
        { TotpModule },
        { UsersModule },
      ] = await Promise.all([
        import('./iam.module.js'),
        import('./auth-audit/auth-audit.module.js'),
        import('./auth/auth.module.js'),
        import('./credentials/credentials.module.js'),
        import('./oauth/oauth.module.js'),
        import('./otp/otp.module.js'),
        import('./sessions/sessions.module.js'),
        import('./totp/totp.module.js'),
        import('./users/users.module.js'),
      ]);

      const imports = Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        IamModule,
      ) as unknown[];
      const exportsList = Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        IamModule,
      ) as unknown[];

      expect(imports).toEqual([
        AuthAuditModule,
        CredentialsModule,
        OtpModule,
        TotpModule,
        OAuthModule,
        SessionsModule,
        UsersModule,
        AuthModule,
      ]);
      expect(exportsList).toEqual([AuthModule, UsersModule]);
    } finally {
      for (const [key, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) delete processEnvironment[key];
        else processEnvironment[key] = value;
      }
    }
  }, 30_000);
});
