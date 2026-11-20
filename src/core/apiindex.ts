import { ACC, type ClassFile } from './classfile.js';

/*
 * Symbol index of one server API version: every public/protected member of
 * every class, plus the JDK supertypes they inherit from, so that a lookup can
 * walk the hierarchy the same way the JVM does at link time.
 */

export interface ApiClass {
  /** c = class, i = interface (annotations included), e = enum */
  k: 'c' | 'i' | 'e';
  s?: string;
  i?: string[];
  /** "name:descriptor" */
  f: string[];
  /** "name(args)ret" */
  m: string[];
}

export interface ApiIndex {
  format: 1;
  /** Minecraft version the index stands for, e.g. "1.21.4" or "26.3" */
  target: string;
  /** maven coordinates the symbols were read from */
  artifacts: string[];
  /** highest class file major in the API = the Java the server needs */
  javaMajor: number;
  /** packages of the API proper (JDK packages excluded) */
  packages: string[];
  classes: Record<string, ApiClass>;
}

export type Resolution = 'found' | 'missing' | 'unknown';

export const packageOf = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf('/')));

const visible = (access: number) => (access & (ACC.PUBLIC | ACC.PROTECTED)) !== 0;

export function apiClassOf(cf: ClassFile): ApiClass {
  const k = cf.access & ACC.INTERFACE ? 'i' : cf.access & ACC.ENUM ? 'e' : 'c';
  const c: ApiClass = {
    k,
    f: cf.fields.filter(x => visible(x.access)).map(x => `${x.name}:${x.desc}`),
    m: cf.methods.filter(x => visible(x.access)).map(x => x.name + x.desc),
  };
  if (cf.superName) c.s = cf.superName;
  if (cf.interfaces.length) c.i = cf.interfaces;
  return c;
}

export function buildIndex(target: string, artifacts: string[], classFiles: ClassFile[], jdk: Record<string, ApiClass> = {}): ApiIndex {
  const classes: Record<string, ApiClass> = {};
  const packages = new Set<string>();
  let javaMajor = 0;
  for (const cf of classFiles) {
    if (cf.name.endsWith('module-info') || cf.name.endsWith('package-info')) continue;
    classes[cf.name] = apiClassOf(cf);
    packages.add(packageOf(cf.name));
    javaMajor = Math.max(javaMajor, cf.major);
  }
  for (const [name, c] of Object.entries(jdk)) classes[name] ??= c;
  return { format: 1, target, artifacts, javaMajor, packages: [...packages].sort(), classes };
}

/** Read-side wrapper: lazy member sets and JVM-style resolution through supertypes. */
export class Api {
  readonly packages: Set<string>;
  private sets = new Map<string, { f: Set<string>; m: Set<string> }>();

  constructor(readonly index: ApiIndex) {
    this.packages = new Set(index.packages);
  }

  get target() { return this.index.target; }

  cls(name: string): ApiClass | undefined {
    return Object.hasOwn(this.index.classes, name) ? this.index.classes[name] : undefined;
  }

  has(name: string) { return this.cls(name) !== undefined; }

  private members(name: string, c: ApiClass) {
    let s = this.sets.get(name);
    if (!s) this.sets.set(name, (s = { f: new Set(c.f), m: new Set(c.m) }));
    return s;
  }

  /**
   * `found` if the member is declared on the owner or any supertype,
   * `unknown` if the walk hit a type outside the index (a library we did not
   * index), `missing` only when the whole hierarchy is known and lacks it.
   */
  resolve(owner: string, kind: 'field' | 'method', key: string): Resolution {
    const seen = new Set<string>();
    let unknown = false;
    const visit = (name: string): boolean => {
      if (seen.has(name)) return false;
      seen.add(name);
      const c = this.cls(name);
      if (!c) { unknown = true; return false; }
      const s = this.members(name, c);
      if ((kind === 'field' ? s.f : s.m).has(key)) return true;
      if (c.s && visit(c.s)) return true;
      for (const i of c.i ?? []) if (visit(i)) return true;
      return false;
    };
    if (visit(owner)) return 'found';
    return unknown ? 'unknown' : 'missing';
  }
}
