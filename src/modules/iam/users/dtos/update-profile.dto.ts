import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import {
  LocaleField,
  UserNameField,
} from '@common/decorators/validations/field.decorator.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';

export class UpdateProfileDto {
  @ApiPropertyOptional({
    description:
      'Updated full display name (2–100 chars; must contain at least two words of Latin or Arabic letters, minimum 2 letters per word).',
    type: String,
    minLength: 2,
    maxLength: 100,
    pattern: '^[\\u0600-\\u06FFa-zA-Z]{2,}\\s+[\\u0600-\\u06FFa-zA-Z\\s]{2,}$',
    example: 'Jane Doe',
  })
  @IsOptional()
  @UserNameField()
  displayName?: string;

  @ApiPropertyOptional({
    description: 'Updated preferred UI and notification language (`en` or `ar`).',
    enum: SupportedLanguage,
    enumName: 'SupportedLanguage',
    example: SupportedLanguage.AR,
  })
  @IsOptional()
  @LocaleField()
  locale?: SupportedLanguage;
}
