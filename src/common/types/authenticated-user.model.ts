import type { SystemRoleEnum } from '@common/enums/roles.enum.js';

export interface AuthenticatedUser {
  userId: string;
  sessionId: string;
  role?: SystemRoleEnum;
}
