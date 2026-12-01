import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CaptchaRequestDto {
  @ApiPropertyOptional({
    name: 'cf-turnstile-response',
    description:
      'Cloudflare Turnstile response token. Required when TURNSTILE_SECRET_KEY is configured.',
    maxLength: 2048,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  'cf-turnstile-response'?: string;
}
