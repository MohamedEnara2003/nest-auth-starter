import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SKIPPED_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'dist',
  'coverage',
]);
const DEPLOYMENT_FILE =
  /(?:\.production|^(?:docker-compose|kompose|deployment|kustomization).*\.(?:ya?ml|json|toml)$|^Dockerfile(?:\..*)?$)/i;
const DEPLOYMENT_DIRECTORIES = new Set([
  'deploy',
  'deployment',
  'k8s',
  'kubernetes',
  'helm',
]);
const OPT_OUT_REFERENCE = /\bALLOW_INSECURE_INTERNAL_NETWORK\b/i;

export interface OptOutFinding {
  file: string;
  line: number;
}

/** Finds deployment files that enable the insecure-network opt-out. */
export function findInsecureOptOuts(root = process.cwd()): OptOutFinding[] {
  const findings: OptOutFinding[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) {
          walk(join(directory, entry.name));
        }
        continue;
      }
      const path = join(directory, entry.name);
      const directories = relative(root, directory).split(sep);
      const inDeploymentDirectory = directories.some((part) =>
        DEPLOYMENT_DIRECTORIES.has(part.toLowerCase()),
      );
      if (
        !DEPLOYMENT_FILE.test(entry.name) &&
        !(inDeploymentDirectory && /\.(?:ya?ml|json|toml)$/i.test(entry.name))
      ) {
        continue;
      }

      const lines = readFileSync(path, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        if (OPT_OUT_REFERENCE.test(line)) {
          findings.push({ file: path, line: index + 1 });
        }
      });
    }
  };
  walk(root);
  return findings;
}