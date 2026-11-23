import { IsOptional } from 'class-validator';
import {
  LocaleField,
  UserNameField,
} from '@common/decorators/validations/field.decorator.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';

export class UpdateProfileDto {
  @IsOptional()
  @UserNameField()
  displayName?: string;

  @IsOptional()
  @LocaleField()
  locale?: SupportedLanguage;
}
