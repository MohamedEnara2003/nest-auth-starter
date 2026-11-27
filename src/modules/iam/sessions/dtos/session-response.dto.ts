import { ApiProperty } from '@nestjs/swagger';
import { DeviceTypeEnum } from '@common/enums/device.enum.js';

export class SessionDeviceInfoResponseDto {
  @ApiProperty({
    description: 'Parsed browser name and major version derived from `User-Agent`.',
    type: String,
    example: 'Chrome 131',
  })
  browser!: string;

  @ApiProperty({
    description: 'Parsed operating system name and version derived from `User-Agent`.',
    type: String,
    example: 'Windows 11',
  })
  operatingSystem!: string;

  @ApiProperty({
    description: 'Classified client device form factor.',
    enum: DeviceTypeEnum,
    enumName: 'DeviceTypeEnum',
    example: DeviceTypeEnum.DESKTOP,
  })
  deviceType!: DeviceTypeEnum;
}

export class SessionResponseDto {
  @ApiProperty({
    description: 'Unique session identifier (UUIDv4).',
    type: String,
    format: 'uuid',
    example: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  })
  id!: string;

  @ApiProperty({
    description:
      'Whether this session corresponds to the Bearer access token used on the current request.',
    type: Boolean,
    example: true,
  })
  isCurrent!: boolean;

  @ApiProperty({
    description:
      'Privacy-masked client IP address recorded at session creation (for example `203.0.113.xxx` or `2001:db8::xxxx`), or `null` when unavailable.',
    type: String,
    nullable: true,
    example: '203.0.113.xxx',
  })
  ipAddress!: string | null;

  @ApiProperty({
    description: 'Browser, operating system, and device type parsed from the session `User-Agent`.',
    type: () => SessionDeviceInfoResponseDto,
  })
  deviceInfo!: SessionDeviceInfoResponseDto;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the session was created.',
    type: String,
    format: 'date-time',
    example: '2026-11-24T12:00:00.000Z',
  })
  createdAt!: Date;

  @ApiProperty({
    description:
      'ISO-8601 UTC timestamp when the session refresh token was last rotated, or `null` if never refreshed.',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-11-24T13:45:00.000Z',
  })
  lastUsedAt!: Date | null;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the session expires if not refreshed.',
    type: String,
    format: 'date-time',
    example: '2026-12-01T12:00:00.000Z',
  })
  expiresAt!: Date;
}
