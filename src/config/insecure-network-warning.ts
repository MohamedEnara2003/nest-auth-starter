const INSECURE_NETWORK_WARNING =
  'ALLOW_INSECURE_INTERNAL_NETWORK is enabled; database and Redis connections may be unencrypted';

export function warnIfInsecureInternalNetwork(
  nodeEnv: string | undefined,
  allowInsecure: boolean | undefined,
  emit: {
    warn: (message: string) => void;
    error: (message: string) => void;
    securityEvent?: (
      event: string,
      context: Record<string, unknown>,
      level?: 'error' | 'warn' | 'info',
    ) => void;
  },
): void {
  if (nodeEnv === 'production' && allowInsecure) {
    emit.warn(INSECURE_NETWORK_WARNING);
    emit.error(`SECURITY: ${INSECURE_NETWORK_WARNING}`);
    emit.securityEvent?.(
      'config.insecure_internal_network',
      { nodeEnv, outcome: 'warning' },
      'error',
    );
  }
}
