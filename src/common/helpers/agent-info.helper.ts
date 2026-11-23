import { FastifyRequest } from 'fastify';
import { DeviceTypeEnum } from '../enums/device.enum.js';
import type { IDeviceInfo } from '../types/device.model.js';
import { normalizeIp } from '../utils/ip.util.js';
import Bowser from 'bowser';

const MAX_USER_AGENT_LENGTH = 512;
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

const DEVICE_TYPE_MAP: Readonly<Record<string, DeviceTypeEnum>> = {
  mobile: DeviceTypeEnum.MOBILE,
  tablet: DeviceTypeEnum.TABLET,
  desktop: DeviceTypeEnum.DESKTOP,
};


function getHeaderSafe(req: FastifyRequest, headerName: string): string | undefined {
  const value = req.headers[headerName.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}


function extractDeviceId(req: FastifyRequest): string {
  const candidates: unknown[] = [
    req.cookies?.['deviceId'],
    getHeaderSafe(req, 'x-device-id')
  ];
  return (
    candidates.find(
      (value): value is string =>
        typeof value === 'string' && DEVICE_ID_PATTERN.test(value),
    ) ?? ''
  );
}

export interface ParsedUserAgent {
  browser: string;
  operatingSystem: string;
  deviceType: DeviceTypeEnum;
}

export function parseUserAgent(
  rawUserAgent: string | null | undefined,
): ParsedUserAgent {
  const userAgent = (rawUserAgent ?? '').slice(0, MAX_USER_AGENT_LENGTH);
  let browserName = 'Unknown Browser';
  let operatingSystem = 'Unknown OS';
  let deviceType = DeviceTypeEnum.DESKTOP;

  if (userAgent.trim().length > 0) {
    try {
      const { browser, os, platform } = Bowser.parse(userAgent);

      browserName = browser.name
        ? `${browser.name} ${browser.version?.split('.')[0] ?? ''}`.trim()
        : 'Unknown Browser';

      operatingSystem = os.name
        ? `${os.name} ${os.version ?? ''}`.trim()
        : 'Unknown OS';

      deviceType = DEVICE_TYPE_MAP[platform.type ?? ''] ?? DeviceTypeEnum.DESKTOP;
    } catch {
      // Keep the safe defaults above.
    }
  }

  return {
    browser: browserName,
    operatingSystem,
    deviceType,
  };
}

export function extractDeviceInfo(req: FastifyRequest): IDeviceInfo {
  const ipAddress = normalizeIp(req.ip ?? 'unknown');
  const rawUserAgent = getHeaderSafe(req, 'user-agent');
  const userAgent = (rawUserAgent ?? '').slice(0, MAX_USER_AGENT_LENGTH);
  const { browser, operatingSystem, deviceType } = parseUserAgent(userAgent);

  return {
    deviceId: extractDeviceId(req),
    ipAddress,
    userAgent,
    browser,
    operatingSystem,
    deviceType,
  };
}