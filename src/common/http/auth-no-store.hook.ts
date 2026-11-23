import type { FastifyInstance } from 'fastify';
import { API_PREFIX } from '@common/constants/api.constants.js';
import { setDefaultNoStoreHeader } from './no-store-header.js';

const AUTH_NO_STORE_PATH = new RegExp(
  `^/${API_PREFIX}/(?:auth|sessions|users|admin)(?:/|$)`,
);

export function installAuthNoStoreHook(server: FastifyInstance): void {
  server.addHook('onSend', async (request, reply, payload) => {
    const path = request.url.split('?', 1)[0];
    const isAuthResponse = AUTH_NO_STORE_PATH.test(path);
    setDefaultNoStoreHeader(reply, isAuthResponse);
    return payload;
  });
}
