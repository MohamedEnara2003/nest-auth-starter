import { readFileSync } from 'node:fs';

describe('auth logging safety', () => {
  it('does not stringify or interpolate token-bearing values into log messages', () => {
    const unsafeLogMessage =
      /logger\.(?:log|warn|error|debug|verbose|securityEvent|authEvent)\s*\(\s*(?:`[^`]*\$\{[^}]*(?:token|secret|hash|cookie|password|otp)[^}]*\}[^`]*`|JSON\.stringify\s*\()/i;
    const serviceFiles = [
      new URL('./auth.service.ts', import.meta.url),
      new URL('../sessions/sessions.service.ts', import.meta.url),
    ];

    expect(unsafeLogMessage.test('logger.warn(`token=${signupToken}`)')).toBe(
      true,
    );
    expect(
      unsafeLogMessage.test('logger.error(JSON.stringify(refreshToken))'),
    ).toBe(true);

    for (const serviceFile of serviceFiles) {
      expect(readFileSync(serviceFile, 'utf8')).not.toMatch(unsafeLogMessage);
    }
  });
});
