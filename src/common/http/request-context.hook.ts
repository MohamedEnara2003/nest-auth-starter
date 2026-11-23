import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { extractDeviceInfo } from '../helpers/agent-info.helper.js';
import type { RequestContextService } from '../context/request-context.service.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function extractValidClientUuid(
  rawHeader: string | string[] | undefined,
): string | null {
  const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return UUID_REGEX.test(trimmed) ? trimmed : null;
}

export function installRequestContextHook(
  server: FastifyInstance,
  requestContext: RequestContextService,
): void {
  server.addHook('onRequest', (request, reply, done) => {
    const requestId = randomUUID();
    const clientRequestId = extractValidClientUuid(
      request.headers['x-request-id'],
    );
    request.requestId = requestId;
    reply.header('X-Request-Id', requestId);

    const device = extractDeviceInfo(request);
    requestContext.runWithContext(
      {
        requestId,
        clientRequestId,
        ipAddress: isIP(device.ipAddress) ? device.ipAddress : null,
        userAgent: device.userAgent || null,
        deviceId: device.deviceId || null,
      },
      done,
    );
  });
}
