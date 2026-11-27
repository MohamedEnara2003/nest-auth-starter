import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { OAuthProvider } from '../enums/oauth-provider.enum.js';

export class OAuthProviderParamDto {
  @ApiProperty({
    description: 'Supported OAuth 2.0 / OpenID Connect provider slug.',
    enum: OAuthProvider,
    enumName: 'OAuthProvider',
    example: OAuthProvider.GOOGLE,
  })
  @IsEnum(OAuthProvider, { message: 'validation.provider.invalid' })
  provider!: OAuthProvider;
}
