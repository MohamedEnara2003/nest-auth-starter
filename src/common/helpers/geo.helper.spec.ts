import {
  configureGeo,
  extractGeoInfo,
} from '@common/helpers/geo.helper.js';
import * as geoip from 'geoip-lite';
import { FastifyRequest } from 'fastify';

vi.mock('geoip-lite', () => ({
  lookup: vi.fn(),
}));

describe('extractGeoInfo', () => {
  beforeEach(() => {
    configureGeo({ enabled: true, allowMock: false });
    vi.clearAllMocks();
  });

  it('returns no location when GeoIP is disabled', () => {
    configureGeo({ enabled: false, allowMock: false });

    expect(extractGeoInfo({ ip: '8.8.8.8' } as FastifyRequest)).toEqual({
      country: null,
      region: null,
      city: null,
      timezone: null,
      source: 'none',
    });
    expect(geoip.lookup).not.toHaveBeenCalled();
  });

  it('skips lookup for private addresses', () => {
    expect(extractGeoInfo({ ip: '172.20.1.5' } as FastifyRequest).source).toBe('none');
    expect(geoip.lookup).not.toHaveBeenCalled();
  });

  it('returns the lookup result for a public client IP', () => {
    vi.mocked(geoip.lookup).mockReturnValue({
      country: 'US',
      region: 'CA',
      city: 'Mountain View',
      timezone: 'America/Los_Angeles',
      eu: '0',
      ll: [37.4, -122.1],
      metro: 807,
      area: 1000,
      range: [134744064, 134744319],
    });

    expect(extractGeoInfo({ ip: '8.8.8.8' } as FastifyRequest)).toEqual({
      country: 'US',
      region: 'CA',
      city: 'Mountain View',
      timezone: 'America/Los_Angeles',
      source: 'geoip-lite',
    });
  });

  it('uses the configured development mock IP only when allowed', () => {
    configureGeo({
      enabled: true,
      mockIp: '8.8.8.8',
      allowMock: true,
    });
    vi.mocked(geoip.lookup).mockReturnValue({
      country: 'US',
      region: 'CA',
      city: 'Mountain View',
      timezone: 'America/Los_Angeles',
      eu: '0',
      ll: [37.4, -122.1],
      metro: 807,
      area: 1000,
      range: [134744064, 134744319],
    });

    expect(extractGeoInfo({ ip: '127.0.0.1' } as FastifyRequest).country).toBe(
      'US',
    );
    expect(geoip.lookup).toHaveBeenCalledWith('8.8.8.8');

    configureGeo({
      enabled: true,
      mockIp: '8.8.8.8',
      allowMock: false,
    });
    vi.mocked(geoip.lookup).mockClear();
    expect(extractGeoInfo({ ip: '127.0.0.1' } as FastifyRequest).source).toBe(
      'none',
    );
    expect(geoip.lookup).not.toHaveBeenCalled();
  });
});
