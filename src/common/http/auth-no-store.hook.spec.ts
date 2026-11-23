import Fastify from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { API_PREFIX } from '@common/constants/api.constants.js';
import { installAuthNoStoreHook } from './auth-no-store.hook.js';

describe('installAuthNoStoreHook', () => {
  it('forces no-store on auth and sessions paths under the shared API prefix', async () => {
    const server = Fastify();
    installAuthNoStoreHook(server);
    const cacheable = async (
      _request: FastifyRequest,
      reply: FastifyReply,
    ) => {
      reply.header('Cache-Control', 'public, max-age=60');
      return reply.send('ok');
    };

    server.get(`/${API_PREFIX}/auth`, cacheable);
    server.get(`/${API_PREFIX}/sessions/list`, cacheable);
    server.get(`/${API_PREFIX}/users/me`, cacheable);
    server.get('/api/v10/auth', cacheable);

    try {
      const auth = await server.inject({ method: 'GET', url: `/${API_PREFIX}/auth?x=1` });
      const sessions = await server.inject({
        method: 'GET',
        url: `/${API_PREFIX}/sessions/list`,
      });
      const users = await server.inject({
        method: 'GET',
        url: `/${API_PREFIX}/users/me`,
      });
      const otherVersion = await server.inject({
        method: 'GET',
        url: '/api/v10/auth',
      });

      expect(auth.headers['cache-control']).toBe('no-store');
      expect(sessions.headers['cache-control']).toBe('no-store');
      expect(users.headers['cache-control']).toBe('no-store');
      expect(otherVersion.headers['cache-control']).toBe('public, max-age=60');
    } finally {
      await server.close();
    }
  });
});
