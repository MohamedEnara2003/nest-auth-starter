import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { expand } from 'dotenv-expand';

const preStartThreadpoolSize = process.env.UV_THREADPOOL_SIZE;

export function getRawEnvironment(): NodeJS.ProcessEnv {
  return process.env;
}

export function getNodeEnvironment(): string {
  return process.env.NODE_ENV ?? 'development';
}

export function getPreStartThreadpoolSize(): string | undefined {
  return preStartThreadpoolSize;
}

const nodeEnv = getNodeEnvironment();
const envFilePaths = [`.env.${nodeEnv}`, '.env'];
const parsed: Record<string, string> = {};

for (const envFilePath of envFilePaths) {
  if (!existsSync(envFilePath)) continue;

  for (const [key, value] of Object.entries(parse(readFileSync(envFilePath)))) {
    if (!(key in parsed)) parsed[key] = value;
  }
}

expand({ parsed });
