import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const FIXTURES = join(import.meta.dirname, 'fixtures', 'classes');

/** Every .class under a fixture folder, keyed by its path inside the jar. */
export function classesIn(folder: string): Record<string, Uint8Array> {
  const root = join(FIXTURES, folder);
  const out: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.class')) out[relative(root, p).split(sep).join('/')] = new Uint8Array(readFileSync(p));
    }
  };
  walk(root);
  return out;
}

export const classBytes = (folder: string, path: string) => classesIn(folder)[path]!;
