import { FastifyReply, FastifyRequest } from 'fastify';

// src/common/interfaces/cookie-service.interface.ts
export const COOKIE_SERVICE_TOKEN = 'COOKIE_SERVICE_TOKEN';

export interface ICookieService {
  set(res: FastifyReply, name: string, value: string, options?: any): void;
  get(req: FastifyRequest, name: string): string | undefined;
  clear(res: FastifyReply, name: string, options?: any): void;
  setSignupToken(res: FastifyReply, value: string): void;
  clearSignupToken(res: FastifyReply): void;
  setOAuthTxCookie(res: FastifyReply, value: string): void;
  clearOAuthTxCookie(res: FastifyReply): void;
  getOAuthTxCookie(req: FastifyRequest): string | undefined;
  setOAuthHandoffCookie(res: FastifyReply, value: string): void;
  clearOAuthHandoffCookie(res: FastifyReply): void;
  getOAuthHandoffCookie(req: FastifyRequest): string | undefined;
}
