import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class OAuthExchangeDto {
  @ApiProperty({
    description:
      'Single-use OAuth handoff code extracted from the frontend redirect URL fragment (`#code=...`). Must be exchanged together with the HttpOnly `oauth_handoff` / `__Secure-oauth_handoff` cookie and matching `User-Agent` within `OAUTH_HANDOFF_TTL_SECONDS` (default 60s).',
    type: String,
    minLength: 1,
    maxLength: 256,
    example: 'ho_9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'validation.handoffCode.invalid' })
  @IsNotEmpty({ message: 'validation.handoffCode.invalid' })
  @MaxLength(256, { message: 'validation.handoffCode.invalid' })
  code!: string;
}
