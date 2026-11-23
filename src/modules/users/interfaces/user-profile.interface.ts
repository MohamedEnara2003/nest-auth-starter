import type { SupportedLanguage } from '@common/types/i18n.type.js';
import type { SystemRoleEnum } from '@common/enums/roles.enum.js';
import type { UserStatus } from '../enums/user-status.enum.js';

export interface UserProfile {
  id: string;
  email: string;
  displayName: string | null;
  locale: SupportedLanguage;
  role: SystemRoleEnum;
  status: UserStatus;
  twoFactorEnabled: boolean;
  hasPassword: boolean;
  createdAt: Date;
}
