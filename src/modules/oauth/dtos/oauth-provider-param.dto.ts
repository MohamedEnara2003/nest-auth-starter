import { IsEnum } from 'class-validator';
import { OAuthProvider } from '@modules/auth/enums/auth-provider.enum.js';

export class OAuthProviderParamDto {
  @IsEnum(OAuthProvider, { message: 'validation.provider.invalid' })
  provider!: OAuthProvider;
}
