import 'fastify';
import { SupportedLanguage } from './i18n.type.ts';
import type { AuthenticatedUser } from './authenticated-user.model.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthenticatedUser;
    requestId?: string;
    lang?: SupportedLanguage;
  }
}
