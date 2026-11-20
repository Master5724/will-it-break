import { describe, expect, it } from 'vitest';
import { parseClass, typesInDescriptor, ACC } from '../src/core/classfile.js';
import { classBytes } from './helpers.js';

describe('parseClass', () => {
  const plug = parseClass(classBytes('plugin', 'com/example/Plug.class'));

  it('reads the header', () => {
    expect(plug.name).toBe('com/example/Plug');
    expect(plug.major).toBe(61);
    expect(plug.superName).toBe('java/lang/Object');
    expect(plug.interfaces).toEqual([]);
  });

  it('collects method, field and interface refs with owner and descriptor', () => {
    const refs = plug.memberRefs.map(r => `${r.kind} ${r.owner}.${r.name}${r.kind === 'field' ? ':' : ''}${r.desc}`);
    expect(refs).toEqual(expect.arrayContaining([
      'method org/bukkit/Thing.old()V',
      'method org/bukkit/Thing.kept(IJ)Ljava/lang/String;',
      'method org/bukkit/Thing.inherited()V',
      'method org/bukkit/Thing.upper()Ljava/lang/String;',
      'method org/bukkit/Thing.name()Ljava/lang/String;',
      'field org/bukkit/Thing.count:I',
      'field org/bukkit/Kind.BETA:Lorg/bukkit/Kind;',
      'method org/bukkit/Kind.ordinal()I',
      'method org/bukkit/Gone.hello()V',
    ]));
  });

  it('collects class refs, including arrays reduced to their element', () => {
    expect(plug.classRefs).toEqual(expect.arrayContaining([
      'org/bukkit/Gone', 'org/bukkit/craftbukkit/v1_19_R3/CraftServer', 'com/example/Shaded',
    ]));
    expect(plug.classRefs.some(c => c.startsWith('['))).toBe(false);
  });

  it('collects string constants', () => {
    // javac turns concatenation into an indy recipe: the literal ends in a placeholder char
    expect(plug.strings.some(s => s.startsWith('org.bukkit.craftbukkit.'))).toBe(true);
    expect(plug.strings).toContain('[.]');
  });

  it('survives long and double constants (two constant-pool slots)', () => {
    expect(plug.fields.map(f => `${f.name}:${f.desc}`)).toEqual(expect.arrayContaining(['BIG:J', 'PI2:D', 'F:F']));
  });

  it('lists declared members with access flags', () => {
    const base = parseClass(classBytes('oldapi', 'org/bukkit/Base.class'));
    const byName = Object.fromEntries(base.methods.map(m => [m.name, m.access]));
    expect(byName.inherited! & ACC.PUBLIC).toBeTruthy();
    expect(byName.prot! & ACC.PROTECTED).toBeTruthy();
    expect(byName.hidden! & ACC.PRIVATE).toBeTruthy();
    expect(base.access & ACC.ABSTRACT).toBeTruthy();
  });

  it('tells interfaces and enums apart', () => {
    expect(parseClass(classBytes('newapi', 'org/bukkit/Kind.class')).access & ACC.INTERFACE).toBeTruthy();
    const oldKind = parseClass(classBytes('oldapi', 'org/bukkit/Kind.class'));
    expect(oldKind.access & ACC.ENUM).toBeTruthy();
    expect(oldKind.superName).toBe('java/lang/Enum');
  });

  it('rejects what is not a class file', () => {
    expect(() => parseClass(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toThrow(/class file/);
  });
});

describe('typesInDescriptor', () => {
  it('returns object types, arrays unwrapped, primitives skipped', () => {
    expect(typesInDescriptor('(ILorg/bukkit/Thing;[Lorg/bukkit/Kind;[[J)Ljava/lang/String;'))
      .toEqual(['org/bukkit/Thing', 'org/bukkit/Kind', 'java/lang/String']);
    expect(typesInDescriptor('I')).toEqual([]);
  });
});

describe('javaSignature', () => {
  it('turns descriptors into readable Java', async () => {
    const { javaSignature } = await import('../src/core/checks.js');
    expect(javaSignature('org/bukkit/command/SimpleCommandMap', '<init>', '(Lorg/bukkit/Server;)V')).toBe('new org.bukkit.command.SimpleCommandMap(Server)');
    expect(javaSignature('org/bukkit/Thing', 'kept', '(IJ[[Ljava/lang/String;)Ljava/lang/String;')).toBe('org.bukkit.Thing.kept(int, long, String[][])');
    expect(javaSignature('a/B$C', 'x', '()V')).toBe('a.B.C.x()');
  });
});
