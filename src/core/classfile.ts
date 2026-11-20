/*
 * Minimal Java class file reader (JVMS chapter 4). It reads the constant pool,
 * the header and the declared members; method bodies are never decoded,
 * because every symbol a class can link against already sits in the pool.
 */

export const ACC = {
  PUBLIC: 0x0001,
  PRIVATE: 0x0002,
  PROTECTED: 0x0004,
  STATIC: 0x0008,
  INTERFACE: 0x0200,
  ABSTRACT: 0x0400,
  SYNTHETIC: 0x1000,
  ANNOTATION: 0x2000,
  ENUM: 0x4000,
} as const;

export type RefKind = 'field' | 'method' | 'imethod';

export interface MemberRef {
  kind: RefKind;
  owner: string;
  name: string;
  desc: string;
}

export interface Member {
  name: string;
  desc: string;
  access: number;
}

export interface ClassFile {
  name: string;
  major: number;
  minor: number;
  access: number;
  superName: string | null;
  interfaces: string[];
  /** CONSTANT_Class entries, array types reduced to their element type (primitive arrays dropped) */
  classRefs: string[];
  memberRefs: MemberRef[];
  strings: string[];
  fields: Member[];
  methods: Member[];
}

type Entry =
  | { tag: 1; text: string }
  | { tag: 7 | 8 | 16 | 19 | 20; index: number }
  | { tag: 9 | 10 | 11 | 12 | 17 | 18; a: number; b: number }
  | { tag: 3 | 4 | 5 | 6 | 15 };

const REF_KIND: Record<number, RefKind> = { 9: 'field', 10: 'method', 11: 'imethod' };

/** Modified UTF-8 (JVMS 4.4.7): NUL as C0 80, supplementary chars as surrogate pairs. */
function decodeMutf8(b: Uint8Array, start: number, end: number): string {
  let out = '';
  let i = start;
  while (i < end) {
    const x = b[i++]!;
    if (x < 0x80) out += String.fromCharCode(x);
    else if ((x & 0xe0) === 0xc0) out += String.fromCharCode(((x & 0x1f) << 6) | (b[i++]! & 0x3f));
    else {
      const y = b[i++]!;
      const z = b[i++]!;
      out += String.fromCharCode(((x & 0x0f) << 12) | ((y & 0x3f) << 6) | (z & 0x3f));
    }
  }
  return out;
}

/** "[[Lorg/x/Y;" -> "org/x/Y", "[I" -> null, plain names unchanged. */
export function elementType(name: string): string | null {
  if (!name.startsWith('[')) return name;
  const t = name.replace(/^\[+/, '');
  return t.startsWith('L') && t.endsWith(';') ? t.slice(1, -1) : null;
}

/** Object types named in a field or method descriptor, in order of appearance. */
export function typesInDescriptor(desc: string): string[] {
  const out: string[] = [];
  for (const m of desc.matchAll(/L([^;]+);/g)) out.push(m[1]!);
  return out;
}

export function parseClass(bytes: Uint8Array): ClassFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;
  const u1 = () => bytes[p++]!;
  const u2 = () => { const v = view.getUint16(p); p += 2; return v; };
  const u4 = () => { const v = view.getUint32(p); p += 4; return v; };

  if (bytes.length < 10 || view.getUint32(0) !== 0xcafebabe) throw new Error('Not a class file (bad magic)');
  p = 4;
  const minor = u2();
  const major = u2();

  const count = u2();
  const pool: (Entry | undefined)[] = new Array(count);
  for (let i = 1; i < count; i++) {
    const tag = u1();
    switch (tag) {
      case 1: {
        const len = u2();
        pool[i] = { tag: 1, text: decodeMutf8(bytes, p, p + len) };
        p += len;
        break;
      }
      case 3: case 4: p += 4; pool[i] = { tag }; break;
      case 5: case 6: p += 8; pool[i] = { tag }; i++; break; // takes two slots
      case 7: case 8: case 16: case 19: case 20: pool[i] = { tag, index: u2() }; break;
      case 9: case 10: case 11: case 12: case 17: case 18: pool[i] = { tag, a: u2(), b: u2() }; break;
      case 15: p += 3; pool[i] = { tag }; break;
      default: throw new Error(`Corrupt class file: unknown constant tag ${tag} at #${i}`);
    }
  }

  const utf = (i: number): string => {
    const e = pool[i];
    if (!e || e.tag !== 1) throw new Error(`Corrupt class file: #${i} is not Utf8`);
    return e.text;
  };
  const className = (i: number): string => {
    const e = pool[i];
    if (!e || e.tag !== 7) throw new Error(`Corrupt class file: #${i} is not a Class`);
    return utf(e.index);
  };

  const classRefs = new Set<string>();
  const strings: string[] = [];
  const memberRefs: MemberRef[] = [];
  for (const e of pool) {
    if (!e) continue;
    if (e.tag === 7) {
      const t = elementType(utf(e.index));
      if (t) classRefs.add(t);
    } else if (e.tag === 8) strings.push(utf(e.index));
    else if (e.tag === 9 || e.tag === 10 || e.tag === 11) {
      const nat = pool[e.b];
      if (!nat || nat.tag !== 12) throw new Error('Corrupt class file: bad NameAndType');
      memberRefs.push({ kind: REF_KIND[e.tag]!, owner: className(e.a), name: utf(nat.a), desc: utf(nat.b) });
    }
  }

  const access = u2();
  const name = className(u2());
  const superIndex = u2();
  const superName = superIndex === 0 ? null : className(superIndex);
  const interfaces: string[] = [];
  for (let n = u2(); n > 0; n--) interfaces.push(className(u2()));

  const members = (): Member[] => {
    const out: Member[] = [];
    for (let n = u2(); n > 0; n--) {
      const acc = u2();
      const mName = utf(u2());
      const desc = utf(u2());
      for (let a = u2(); a > 0; a--) { p += 2; const len = u4(); p += len; }
      out.push({ name: mName, desc, access: acc });
    }
    return out;
  };
  const fields = members();
  const methods = members();

  return { name, major, minor, access, superName, interfaces, classRefs: [...classRefs], memberRefs, strings, fields, methods };
}
