export interface IGeoInfo {
  country: string | null;
  region: string | null;
  city: string | null;
  timezone: string | null;
  source: 'geoip-lite' | 'none';
}
