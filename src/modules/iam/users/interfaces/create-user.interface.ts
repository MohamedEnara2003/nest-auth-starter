import type { SupportedLanguage } from '@common/types/i18n.type.js';
import type { SignupGeoSource } from '../enums/signup-geo-source.enum.js';

export interface CreateUserGeo {
  signupIp?: string;
  signupCountry?: string;
  signupRegion?: string;
  signupCity?: string;
  signupTimezone?: string;
  signupGeoSource?: SignupGeoSource;
  signupGeoResolvedAt?: Date;
}

export interface CreateUserParams {
  email: string;
  displayName: string | null;
  locale: SupportedLanguage;
  markEmailVerified?: boolean;
  geo?: CreateUserGeo;
}
