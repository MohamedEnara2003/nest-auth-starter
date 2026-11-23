import type { FastifyReply } from 'fastify';

export function setDefaultNoStoreHeader(
  reply: FastifyReply,
  force = false,
): void {
  if (force || !reply.hasHeader('cache-control')) {
    reply.header('Cache-Control', 'no-store');
  }
}
