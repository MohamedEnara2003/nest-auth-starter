import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface LuaScript {
  readonly name: string;
  readonly source: string;
  readonly sha: string;
}


export function loadLuaScript(relativePath: string): LuaScript {
  const source = readFileSync(join(import.meta.dirname, relativePath), 'utf8');
  return {
    name: relativePath,
    source,
    sha: createHash('sha1').update(source).digest('hex'),
  };
}