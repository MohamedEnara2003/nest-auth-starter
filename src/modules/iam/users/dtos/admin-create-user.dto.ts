import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional } from 'class-validator';
import {
  EmailField,
  PasswordField,
  UserNameField,
} from '@common/decorators/validations/field.decorator.js';
import { SystemRoleEnum } from '@common/enums/roles.enum.js';
import { SupportedLanguage } from '@common/types/i18n.type.js';

export const ADMIN_ASSIGNABLE_ROLES = [
  SystemRoleEnum.USER,
  SystemRoleEnum.ADMIN,
] as const;

export type AdminAssignableRole = (typeof ADMIN_ASSIGNABLE_ROLES)[number];

export class AdminCreateUserDto {
  @ApiProperty({
    description: 'Primary email address (confirmed immediately upon creation).',
    type: String,
    format: 'email',
    example: 'new.user@example.com',
  })
  @EmailField()
  email!: string;

  @ApiProperty({
    description: 'Initial strong password for the user.',
    type: String,
    format: 'password',
    example: 'Str0ng!Pass#2026',
  })
  @PasswordField()
  password!: string;

  @ApiPropertyOptional({
    description: 'Optional display name.',
    type: String,
    example: 'New User',
  })
  @IsOptional()
  @UserNameField()
  displayName?: string;

  @ApiPropertyOptional({
    description: 'Preferred UI and notification language.',
    enum: SupportedLanguage,
    enumName: 'SupportedLanguage',
    default: SupportedLanguage.EN,
  })
  @IsOptional()
  @IsEnum(SupportedLanguage, { message: 'validation.locale.invalid' })
  locale?: SupportedLanguage;

  @ApiPropertyOptional({
    description: 'Assignable role (`user` or `admin` only; `super_admin` is forbidden).',
    enum: ADMIN_ASSIGNABLE_ROLES,
    default: SystemRoleEnum.USER,
    example: SystemRoleEnum.USER,
  })
  @IsOptional()
  @IsIn(ADMIN_ASSIGNABLE_ROLES, { message: 'validation.invalid' })
  role?: AdminAssignableRole;
}
