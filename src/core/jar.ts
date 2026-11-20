import { strFromU8, unzipSync } from 'fflate';
import { parse } from 'yaml';
import { parseClass, type ClassFile } from './classfile.js';

export interface PluginDescriptor {
  file: 'plugin.yml' | 'paper-plugin.yml';
  name?: string;
  version?: string;
  main?: string;
  apiVersion?: string;
  /** plugins that must be installed for this one to load */
  depend: string[];
  error?: string;
}

export interface PluginJar {
  classes: ClassFile[];
  descriptor: PluginDescriptor | null;
  parseErrors: string[];
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : []);

function readDescriptor(file: PluginDescriptor['file'], text: string): PluginDescriptor {
  let y: Record<string, unknown>;
  try {
    // failsafe keeps every scalar a string, so "1.20" does not turn into 1.2
    const parsed: unknown = parse(text, { schema: 'failsafe' });
    y = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch (e) {
    return { file, depend: [], error: (e as Error).message.split('\n')[0] };
  }
  let depend = list(y.depend);
  if (file === 'paper-plugin.yml') {
    // dependencies: { server: { Name: { required: true } } }; required defaults to true
    const server = (y.dependencies as Record<string, unknown> | undefined)?.server;
    depend = server && typeof server === 'object'
      ? Object.entries(server as Record<string, Record<string, unknown> | null>)
        .filter(([, d]) => str(d?.required) !== 'false')
        .map(([n]) => n)
      : [];
  }
  return { file, name: str(y.name), version: str(y.version), main: str(y.main), apiVersion: str(y['api-version']), depend };
}

/**
 * Classes under META-INF (multi-release variants, only loaded on newer Java)
 * and module-info are skipped: they are not what the server loads.
 */
export function readJar(bytes: Uint8Array): PluginJar {
  const files = unzipSync(bytes, {
    filter: f => f.name === 'plugin.yml' || f.name === 'paper-plugin.yml'
      || (f.name.endsWith('.class') && !f.name.startsWith('META-INF/') && !f.name.endsWith('module-info.class')),
  });
  const classes: ClassFile[] = [];
  const parseErrors: string[] = [];
  for (const [name, data] of Object.entries(files)) {
    if (!name.endsWith('.class')) continue;
    try { classes.push(parseClass(data)); } catch (e) { parseErrors.push(`${name}: ${(e as Error).message}`); }
  }
  // Paper prefers paper-plugin.yml when both are present
  const file = files['paper-plugin.yml'] ? 'paper-plugin.yml' : files['plugin.yml'] ? 'plugin.yml' : null;
  const descriptor = file ? readDescriptor(file, strFromU8(files[file]!)) : null;
  return { classes, descriptor, parseErrors };
}
