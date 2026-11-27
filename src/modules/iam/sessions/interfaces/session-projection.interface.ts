import type { DeviceTypeEnum } from '@common/enums/device.enum.js';

export interface SessionDeviceProjection {
  browser: string;
  operatingSystem: string;
  deviceType: DeviceTypeEnum;
}

export interface SessionProjection {
  id: string;
  isCurrent: boolean;
  ipAddress: string | null;
  deviceInfo: SessionDeviceProjection;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
}
