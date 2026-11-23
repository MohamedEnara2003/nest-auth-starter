import { IsEnum } from 'class-validator';
import { OAuthProvider } from '../enums/oauth-provider.enum.js';

export class OAuthProviderParamDto {
  @IsEnum(OAuthProvider, { message: 'validation.provider.invalid' })
  provider!: OAuthProvider;
}
