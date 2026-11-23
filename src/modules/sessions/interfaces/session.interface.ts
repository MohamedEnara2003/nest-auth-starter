import type { IDeviceInfo } from '@common/types/device.model.js';

export interface RotateRefreshTokenParams {
  sessionId: string;
  currentHash: Buffer;
  currentPepperVersion: number;
  nextHash: Buffer;
  nextPepperVersion: number;
  rotatedAt: Date;
  expiresAt: Date;
}

export interface RestoreRefreshTokenParams {
  sessionId: string;
  currentHash: Buffer;
  rotatedAt: Date;
  refreshTokenHash: Buffer;
  pepperVersion: number;
  previousRefreshTokenHash: Buffer | null;
  previousPepperVersion: number | null;
  previousRotatedAt: Date | null;
  lastUsedAt: Date | null;
  expiresAt: Date;
}

export interface CreateSessionParams {
  userId: string;
  refreshTokenHash: Buffer;
  refreshTokenLocator: string;
  pepperVersion: number;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  deviceInfo: IDeviceInfo;
}
