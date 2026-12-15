import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { parseClass } from '../src/core/classfile.js';
import { buildIndex, type ApiClass } from '../src/core/apiindex.js';
import { readJar } from '../src/core/jar.js';
import { check, type Report } from '../src/core/checks.js';
import { classesIn } from './helpers.js';

/* The JDK part of a real index comes from scripts/JdkDump.java; a stub is enough here. */
const JDK: Record<string, ApiClass> = {
  'java/lang/Object': { k: 'c', f: [], m: ['<init>()V', 'hashCode()I', 'equals(Ljava/lang/Object;)Z', 'toString()Ljava/lang/String;', 'getClass()Ljava/lang/Class;'] },
};

const index = (target: string, javaMajor = 65) => {
  const idx = buildIndex(target, ['test:newapi'], Object.values(classesIn('newapi')).map(b => parseClass(b)), JDK);
  idx.javaMajor = javaMajor;
  return idx;
};

const jar = (folder: string, yml: string | null = 'name: Demo\nversion: 1.0\nmain: com.example.Plug\napi-version: "1.21"\n') => {
  const files: Record<string, Uint8Array> = { ...classesIn(folder) };
  if (yml !== null) files['plugin.yml'] = strToU8(yml);
  return readJar(zipSync(files));
};

const codes = (r: Report) => r.findings.map(f => `${f.severity} ${f.code} ${f.symbol}`);

describe('check: broken plugin', () => {
  const r = check(jar('plugin'), index('1.21.4'));

  it('flags a method removed from the target API', () => {
    expect(codes(r)).toContain('error MISSING_METHOD org/bukkit/Thing.old()V');
  });

  it('flags a removed class once, without repeating its members', () => {
    expect(codes(r)).toContain('error MISSING_CLASS org/bukkit/Gone');
    expect(codes(r).some(c => c.includes('Gone.hello'))).toBe(false);
  });

  it('resolves members inherited from superclasses, interfaces and the JDK', () => {
    const syms = r.findings.map(f => f.symbol);
    for (const ok of ['org/bukkit/Thing.kept(IJ)Ljava/lang/String;', 'org/bukkit/Thing.inherited()V', 'org/bukkit/Thing.upper()Ljava/lang/String;', 'org/bukkit/Thing.count:I'])
      expect(syms).not.toContain(ok);
  });

  it('downgrades enum-to-interface changes to warnings, because the server rewrites them at load', () => {
    expect(codes(r)).toContain('warning REWRITTEN org/bukkit/Kind');
    expect(codes(r)).toContain('warning MISSING_FIELD org/bukkit/Kind.BETA:Lorg/bukkit/Kind;');
  });

  it('ignores classes shaded inside the jar', () => {
    expect(r.findings.some(f => f.symbol.includes('Shaded'))).toBe(false);
  });

  it('flags CraftBukkit internals of another version family as an error', () => {
    expect(codes(r)).toContain('error NMS_VERSIONED v1_19_R3');
  });

  it('flags reflective CraftBukkit lookups with package-name parsing', () => {
    expect(codes(r).some(c => c.startsWith('warning REFLECTION'))).toBe(true);
  });

  it('names the plugin classes involved', () => {
    const f = r.findings.find(x => x.code === 'MISSING_METHOD')!;
    expect(f.classes).toEqual(['com/example/Plug']);
  });

  it('reaches the verdict "breaks"', () => {
    expect(r.verdict).toBe('breaks');
    expect(r.plugin.name).toBe('Demo');
    expect(r.plugin.javaMajor).toBe(61);
  });
});

describe('check: Spigot-only API', () => {
  it('softens a removed Spigot extension method to a warning, because plugins skip it on Paper', () => {
    const r = check(jar('spigotext'), index('26.4'));
    expect(codes(r)).toContain('warning SPIGOT_ONLY org/bukkit/Server$Spigot.getConfig()Ljava/lang/Object;');
    expect(r.verdict).toBe('test');
  });
});

describe('check: verdicts', () => {
  it('works when every API symbol resolves', () => {
    const r = check(jar('clean'), index('1.21.4'));
    expect(r.findings.filter(f => f.severity !== 'info')).toEqual([]);
    expect(r.verdict).toBe('works');
  });

  it('needs testing when there are only warnings', () => {
    const r = check(jar('warn'), index('1.21.4'));
    expect(r.verdict).toBe('test');
  });
});

describe('check: Java version', () => {
  it('breaks when the plugin needs a newer Java than the target ships with', () => {
    const r = check(jar('clean'), index('1.20.4', 60));
    expect(codes(r)).toContain('error JAVA_VERSION 61');
  });
});

describe('check: plugin.yml', () => {
  it('breaks when api-version is newer than the target', () => {
    const r = check(jar('clean', 'name: D\nmain: com.example.Clean\napi-version: "1.21.5"\n'), index('1.21.4'));
    expect(codes(r)).toContain('error API_VERSION 1.21.5');
  });

  it('accepts an older or equal api-version', () => {
    for (const v of ['1.13', '1.21', '1.21.4']) {
      const r = check(jar('clean', `name: D\nmain: com.example.Clean\napi-version: "${v}"\n`), index('1.21.4'));
      expect(codes(r).some(c => c.includes('API_VERSION'))).toBe(false);
    }
  });

  it('compares the new 26.x numbering correctly', () => {
    const r = check(jar('clean', 'name: D\nmain: com.example.Clean\napi-version: "1.21"\n'), index('26.3'));
    expect(codes(r).some(c => c.includes('API_VERSION'))).toBe(false);
    const r2 = check(jar('clean', 'name: D\nmain: com.example.Clean\napi-version: "26.3"\n'), index('26.2'));
    expect(codes(r2)).toContain('error API_VERSION 26.3');
  });

  it('warns about legacy mode without api-version', () => {
    const r = check(jar('clean', 'name: D\nmain: com.example.Clean\n'), index('1.21.4'));
    expect(codes(r)).toContain('warning LEGACY_PLUGIN api-version');
  });

  it('lists hard dependencies as info', () => {
    const r = check(jar('clean', 'name: D\nmain: com.example.Clean\napi-version: "1.21"\ndepend: [Vault, ProtocolLib]\n'), index('1.21.4'));
    expect(codes(r)).toContain('info DEPENDS Vault, ProtocolLib');
    expect(r.verdict).toBe('works');
  });

  it('reads paper-plugin.yml too', () => {
    const files: Record<string, Uint8Array> = { ...classesIn('clean'), 'paper-plugin.yml': strToU8('name: P\nmain: com.example.Clean\napi-version: "1.21.5"\n') };
    const r = check(readJar(zipSync(files)), index('1.21.4'));
    expect(r.plugin.descriptor).toBe('paper-plugin.yml');
    expect(codes(r)).toContain('error API_VERSION 1.21.5');
  });

  it('says so when the jar is not a plugin', () => {
    const r = check(jar('clean', null), index('1.21.4'));
    expect(codes(r)).toContain('warning NOT_A_PLUGIN plugin.yml');
  });
});

describe('check: with version history', () => {
  const oldIdx = () => {
    const i = buildIndex('1.20.4', ['test:oldapi'], Object.values(classesIn('oldapi')).map(b => parseClass(b)), JDK);
    i.javaMajor = 65;
    return i;
  };
  const run = (folder: string) => {
    const target = index('1.21.4');
    return check(jar(folder), target, { history: [oldIdx(), target] });
  };

  it('says when a removed symbol was last seen', () => {
    const r = run('plugin');
    const f = r.findings.find(x => x.code === 'MISSING_METHOD')!;
    expect(f.message).toContain('Last seen in 1.20.4');
  });

  it('treats a class that no API version ever had as a server internal, not a removal', () => {
    const r = run('impl');
    expect(codes(r)).not.toContain('error MISSING_CLASS org/bukkit/Impl');
    expect(codes(r)).toContain('warning NMS_INTERNAL server internals');
  });

  it('skips adapter classes written for another server version', () => {
    const r = run('adapter');
    expect(r.findings.filter(f => f.severity === 'error')).toEqual([]);
    expect(codes(r)).toContain('info ADAPTERS 26.1');
  });

  it('ignores field reads inside javac enum-switch helpers (they catch NoSuchFieldError)', () => {
    const r = run('switch');
    expect(codes(r).some(c => c.includes('MISSING_FIELD'))).toBe(false);
  });
});

describe('adapterVersion', () => {
  it('reads versions out of multi-version class names', async () => {
    const { adapterVersion } = await import('../src/core/checks.js');
    expect(adapterVersion('com/x/nms/v1_21_R3/Handler')).toBe('1.21');
    expect(adapterVersion('com/sk89q/impl/v26_1/PaperweightAdapter')).toBe('26.1');
    expect(adapterVersion('me/tab/paper_1_20_5/NMSImpl')).toBe('1.20.5');
    // ViaVersion-style protocol names are not server adapters
    expect(adapterVersion('com/via/listeners/v1_8to1_9/ArmorListener')).toBeNull();
    expect(adapterVersion('com/example/Plug')).toBeNull();
    expect(adapterVersion('com/example/Metrics$1')).toBeNull();
  });
});
