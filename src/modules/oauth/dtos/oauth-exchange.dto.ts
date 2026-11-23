import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class OAuthExchangeDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'validation.handoffCode.invalid' })
  @IsNotEmpty({ message: 'validation.handoffCode.invalid' })
  @MaxLength(256, { message: 'validation.handoffCode.invalid' })
  code!: string;
}
