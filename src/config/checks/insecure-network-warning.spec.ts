import { warnIfInsecureInternalNetwork } from './insecure-network-warning.js';

describe('insecure internal network warning', () => {
  it('logs the production opt-out at error and security-event levels', () => {
    const emit = {
      warn: vi.fn(),
      error: vi.fn(),
      securityEvent: vi.fn(),
    };

    warnIfInsecureInternalNetwork('production', true, emit);
    expect(emit.warn).toHaveBeenCalledWith(
      'ALLOW_INSECURE_INTERNAL_NETWORK is enabled; database and Redis connections may be unencrypted',
    );
    expect(emit.error).toHaveBeenCalledWith(
      expect.stringContaining('SECURITY: ALLOW_INSECURE_INTERNAL_NETWORK'),
    );
    expect(emit.securityEvent).toHaveBeenCalledWith(
      'config.insecure_internal_network',
      expect.objectContaining({ nodeEnv: 'production' }),
      'error',
    );

    vi.clearAllMocks();
    warnIfInsecureInternalNetwork('production', false, emit);
    warnIfInsecureInternalNetwork('development', true, emit);
    expect(emit.warn).not.toHaveBeenCalled();
    expect(emit.error).not.toHaveBeenCalled();
    expect(emit.securityEvent).not.toHaveBeenCalled();
  });
});
