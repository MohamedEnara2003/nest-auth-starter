import { readFileSync } from 'node:fs';

describe('development Compose security defaults', () => {
  it('keeps database and Redis ports loopback-only and requires a password from the environment', () => {
    const compose = readFileSync(
      new URL('../../docker-compose.yml', import.meta.url),
      'utf8',
    );
    const exampleEnv = readFileSync(
      new URL('../../.env.example', import.meta.url),
      'utf8',
    );

    expect(compose).toContain(
      'POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}',
    );
    expect(compose).toContain('"127.0.0.1:5433:5432"');
    expect(compose).toContain('"127.0.0.1:6379:6379"');
    expect(compose).toContain('Development-only stack');
    expect(compose).not.toContain('pass123');
    expect(exampleEnv).toContain('POSTGRES_PASSWORD=');
    expect(exampleEnv).toContain(
      'DB_URL=postgresql://auth_user:${POSTGRES_PASSWORD}@localhost:5433/nest_auth_starter',
    );
  });
});
