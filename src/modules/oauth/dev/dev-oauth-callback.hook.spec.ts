import Fastify from 'fastify';
import fastifyHelmet from '@fastify/helmet';
import { installDevOAuthCallbackRoutes } from './dev-oauth-callback.hook.js';

describe('installDevOAuthCallbackRoutes', () => {
  it('registers /auth/oauth/callback and /settings/security only in development and overrides Helmet CSP with a per-request nonce', async () => {
    const devApp = Fastify();
    await devApp.register(fastifyHelmet, {
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: [`'none'`],
          frameAncestors: [`'none'`],
        },
      },
    });
    installDevOAuthCallbackRoutes(devApp, 'development');

    const loginRes = await devApp.inject({
      method: 'GET',
      url: '/auth/oauth/callback',
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.headers['content-type']).toContain('text/html');
    expect(loginRes.headers['cache-control']).toBe('no-store');
    expect(loginRes.headers['referrer-policy']).toBe('no-referrer');
    expect(loginRes.headers['content-security-policy']).toMatch(
      /script-src 'nonce-[^']+'/,
    );
    expect(loginRes.body).toContain('/api/v1/auth/oauth/exchange');
    expect(loginRes.body).toContain('/api/v1/users/me/oauth/google/link/start');
    expect(loginRes.body).toContain('account_link_required');
    expect(loginRes.body).toContain('history.replaceState');

    const linkRes = await devApp.inject({
      method: 'GET',
      url: '/settings/security',
    });
    expect(linkRes.statusCode).toBe(200);
    expect(linkRes.headers['content-type']).toContain('text/html');
    await devApp.close();
  });

  it('does not register routes in production or test', async () => {
    for (const env of ['production', 'test']) {
      const app = Fastify();
      installDevOAuthCallbackRoutes(app, env);

      const res = await app.inject({
        method: 'GET',
        url: '/auth/oauth/callback',
      });
      expect(res.statusCode).toBe(404);
      await app.close();
    }
  });
});
