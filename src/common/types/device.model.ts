import { DeviceTypeEnum } from "../enums/device.enum.js";


export interface IDeviceInfo {
  deviceId?: string | null;
  ipAddress: string;
  userAgent: string;
  browser: string;
  operatingSystem: string;
  deviceType: DeviceTypeEnum;
}

