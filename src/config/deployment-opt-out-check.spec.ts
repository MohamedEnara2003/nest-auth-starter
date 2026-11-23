import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { findInsecureOptOuts } from './deployment-opt-out-check.js';

describe('deployment insecure-network opt-out check', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'opt-out-check-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('flags any opt-out reference in production env files and deployment manifests', () => {
    writeFileSync(
      join(root, '.env.production'),
      'NODE_ENV=production\nALLOW_INSECURE_INTERNAL_NETWORK=true\n',
    );
    mkdirSync(join(root, 'deploy'));
    writeFileSync(
      join(root, 'deploy', 'docker-compose.production.yml'),
      'environment:\n  ALLOW_INSECURE_INTERNAL_NETWORK: "true"\n',
    );

    const findings = findInsecureOptOuts(root);

    expect(findings.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        join(root, '.env.production'),
        join(root, 'deploy', 'docker-compose.production.yml'),
      ]),
    );
    expect(findings).toHaveLength(2);
  });

  it('ignores development files and node_modules', () => {
    writeFileSync(
      join(root, '.env.development'),
      'ALLOW_INSECURE_INTERNAL_NETWORK=true\n',
    );
    writeFileSync(
      join(root, '.env.production'),
      'ALLOW_INSECURE_INTERNAL_NETWORK=false\n',
    );
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(
      join(root, 'node_modules', 'pkg', '.env.production'),
      'ALLOW_INSECURE_INTERNAL_NETWORK=true\n',
    );

    expect(findInsecureOptOuts(root)).toEqual([
      { file: join(root, '.env.production'), line: 1 },
    ]);
  });

    it('keeps this repository free of the production opt-out', () => {
      expect(findInsecureOptOuts(process.cwd())).toEqual([]);
    });
});