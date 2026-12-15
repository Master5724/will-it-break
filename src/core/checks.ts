import { elementType, typesInDescriptor, type ClassFile } from './classfile.js';
import { Api, packageOf, type ApiIndex } from './apiindex.js';
import type { PluginJar } from './jar.js';

export type Severity = 'error' | 'warning' | 'info';
export type Code =
  | 'MISSING_CLASS' | 'MISSING_METHOD' | 'MISSING_FIELD' | 'CLASS_KIND' | 'REWRITTEN' | 'SPIGOT_ONLY'
  | 'NMS_VERSIONED' | 'NMS_INTERNAL' | 'REFLECTION' | 'VERSION_PARSE'
  | 'LEGACY_CALL' | 'NEWER_API' | 'ADAPTERS' | 'JAVA_VERSION' | 'API_VERSION' | 'LEGACY_PLUGIN' | 'DEPENDS' | 'NOT_A_PLUGIN' | 'PARSE_ERROR';

export interface Finding {
  severity: Severity;
  code: Code;
  /** the API symbol or setting involved, e.g. "org/bukkit/Thing.old()V" */
  symbol: string;
  message: string;
  /** plugin classes that reference it (first few) */
  classes: string[];
  /** how many plugin classes reference it */
  count: number;
}

export type Verdict = 'works' | 'test' | 'breaks';

export interface Report {
  target: string;
  verdict: Verdict;
  plugin: { name?: string; version?: string; main?: string; apiVersion?: string; descriptor?: string; javaMajor: number };
  findings: Finding[];
  stats: { classes: number; apiRefs: number };
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  works: 'Probably works',
  test: 'Needs testing',
  breaks: 'Will break',
};

const MAX_CLASSES = 5;
const ENUM_METHODS = new Set(['values', 'valueOf', 'ordinal', 'name', 'compareTo', 'getDeclaringClass', 'describeConstable']);
const VERSIONED = /^(?:org\/bukkit\/craftbukkit|net\/minecraft\/server)\/(v(\d+)_(\d+)_R\d+)\//;
const INTERNAL = /^(?:org\/bukkit\/craftbukkit|net\/minecraft)\//;
/** Universal jars carry code for proxies and modded servers next to the Bukkit code. */
const OTHER_PLATFORM = /(?:^|\/)(velocity|bungee|bungeecord|waterfall|fabric|forge|neoforge|sponge|nukkit|minestom|folia)(?:\/|$)/i;
const SERVER_API = /^(?:org\/bukkit|org\/spigotmc|io\/papermc|com\/destroystokyo)\//;
/** Spigot-only extensions (Bukkit.spigot(), player.spigot(), …): plugins tend to call them only when not on Paper */
const SPIGOT_EXT = /^org\/bukkit\/.+\$Spigot$/;

export const parseVersion = (v: string) => v.split(/[.-]/).map(n => parseInt(n, 10)).filter(n => !Number.isNaN(n));

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

const dotted = (name: string) => name.replaceAll('/', '.');
const PRIMITIVE: Record<string, string> = { I: 'int', J: 'long', Z: 'boolean', B: 'byte', C: 'char', S: 'short', F: 'float', D: 'double' };

/** "org/bukkit/Foo", "<init>", "(Lorg/bukkit/Server;[I)V" -> "new org.bukkit.Foo(Server, int[])" */
export function javaSignature(owner: string, name: string, desc: string): string {
  const args: string[] = [];
  let i = 1;
  while (i < desc.length && desc[i] !== ')') {
    let dims = 0;
    while (desc[i] === '[') { dims++; i++; }
    let t: string;
    if (desc[i] === 'L') {
      const end = desc.indexOf(';', i);
      const full = desc.slice(i + 1, end);
      t = full.slice(full.lastIndexOf('/') + 1).replaceAll('$', '.');
      i = end + 1;
    } else t = PRIMITIVE[desc[i++]!] ?? '?';
    args.push(t + '[]'.repeat(dims));
  }
  const cls = dotted(owner).replaceAll('$', '.');
  return name === '<init>' ? `new ${cls}(${args.join(', ')})` : `${cls}.${name}(${args.join(', ')})`;
}
const javaOf = (major: number) => major - 44;

export interface CheckOptions {
  /**
   * Every indexed version (the target may be among them). With it a missing
   * symbol is told apart: removed or added within the indexed range (a real
   * break), versus never in any recent API (server internals, or legacy code
   * the plugin guards by version).
   */
  history?: ApiIndex[];
  /** API packages across all versions (manifest.packages) */
  knownPackages?: Set<string>;
  /** API classes removed before the oldest index (manifest.legacyClasses) */
  legacyClasses?: Set<string>;
}

/** Version written into a class name by multi-version plugins: v1_21_R3, v26_1, paper_1_20_5, v1_8to1_9 */
const ADAPTER = /(?:^|[/_$])v?((?:1_\d{1,2}|2[6-9]_\d{1,2})(?:_\d{1,2})?)(?:_R\d+)?(?=$|[/_$])/;

export function adapterVersion(className: string): string | null {
  const m = ADAPTER.exec(className);
  return m ? m[1]!.replaceAll('_', '.') : null;
}

const sameLine = (adapter: string, target: string) =>
  adapter === target || target.startsWith(adapter + '.') || adapter.startsWith(target + '.');

export function check(jar: PluginJar, index: ApiIndex, opts: CheckOptions = {}): Report {
  const api = new Api(index);
  const target = index.target;
  const known = opts.knownPackages ?? api.packages;
  // Paper stopped relocating CraftBukkit (and runs Mojang-mapped) from 1.20.5
  const unrelocated = compareVersions(target, '1.20.5') >= 0;
  const own = new Set(jar.classes.map(c => c.name));
  const hist = (opts.history ?? []).map(i => (i.target === target ? api : new Api(i)))
    .sort((a, b) => compareVersions(a.target, b.target));
  const presence = (has: (a: Api) => boolean) => hist.filter(has).map(a => a.target);
  const story = (vs: string[]) => {
    if (!vs.length) return '';
    if (compareVersions(vs.at(-1)!, target) < 0) return ` Last seen in ${vs.at(-1)}.`;
    if (compareVersions(vs[0]!, target) > 0) return ` It only exists from ${vs[0]}.`;
    return ` It exists in ${vs.join(', ')}.`;
  };

  const found = new Map<string, Finding>();
  const add = (severity: Severity, code: Code, symbol: string, message: string, cls?: string) => {
    const key = `${code} ${symbol}`;
    let f = found.get(key);
    if (!f) found.set(key, (f = { severity, code, symbol, message, classes: [], count: 0 }));
    if (cls && !f.classes.includes(cls)) {
      f.count++;
      if (f.classes.length < MAX_CLASSES) f.classes.push(cls);
    }
  };

  /*
   * A package counts as API if the target has it, or if any indexed version
   * had it and it is the server API proper. Library packages (adventure, ...)
   * only count when the target itself indexed them: otherwise a library we did
   * not download would look "removed".
   */
  const isApi = (t: string) => {
    if (own.has(t) || INTERNAL.test(t)) return false;
    const p = packageOf(t);
    return api.packages.has(p) || (known.has(p) && SERVER_API.test(t));
  };
  const tokens = new Map<string, Set<string>>();
  const internals = new Set<string>();
  /** server classes outside the API that plugins reach anyway (org.spigotmc.SpigotConfig, ...) */
  const implClasses = new Set<string>();
  const adapters = new Map<string, number>();
  const platforms = new Map<string, number>();
  let javaMajor = 0;
  let apiRefs = 0;

  const refTypes = (cf: ClassFile) => {
    const out = new Set(cf.classRefs);
    if (cf.superName) out.add(cf.superName);
    for (const i of cf.interfaces) out.add(i);
    for (const r of cf.memberRefs) for (const t of typesInDescriptor(r.desc)) out.add(t);
    for (const m of [...cf.fields, ...cf.methods]) for (const t of typesInDescriptor(m.desc)) out.add(t);
    return out;
  };

  /*
   * Multi-version plugins carry one adapter per server version and load only
   * one: the exact match, else the newest one older than the target. The rest
   * is never loaded on the target and is skipped.
   */
  const classVersion = new Map(jar.classes.map(cf => [cf.name, adapterVersion(cf.name)]));
  for (const av of classVersion.values()) if (av) adapters.set(av, (adapters.get(av) ?? 0) + 1);
  // an adapter older than every indexed version is not what a recent server loads
  const floor = hist[0]?.target ?? target;
  const picked = [...adapters.keys()].filter(v => sameLine(v, target) || (compareVersions(v, target) <= 0 && compareVersions(v, floor) >= 0))
    .sort(compareVersions).at(-1) ?? null;
  const loaded = (av: string | null) => av === null || av === picked || sameLine(av, target);

  /*
   * Build baseline: the newest API version some referenced symbol first
   * appeared in. The plugin was compiled against at least that, so a symbol
   * already gone by then cannot be on a path its authors run: it lives in
   * shaded libraries or version-guarded legacy code.
   */
  const firstSeen = new Map<string, string | undefined>();
  const seenOnce = (key: string, has: (a: Api) => boolean) => {
    if (!firstSeen.has(key)) firstSeen.set(key, presence(has)[0]);
    return firstSeen.get(key);
  };
  let baseline = hist[0]?.target ?? target;
  const bump = (v: string | undefined) => { if (v && compareVersions(v, baseline) > 0) baseline = v; };

  interface Missing { code: 'MISSING_CLASS' | 'MISSING_METHOD'; sym: string; text: string; vs: string[]; here: string; soft: boolean }
  const missing: Missing[] = [];
  const legacy: { sym: string; here: string; text: string }[] = [];

  for (const cf of jar.classes) {
    javaMajor = Math.max(javaMajor, cf.major);
    const here = cf.name;
    const platform = OTHER_PLATFORM.exec(here)?.[1]?.toLowerCase();
    if (platform) platforms.set(platform, (platforms.get(platform) ?? 0) + 1);
    const skip = platform !== undefined || !loaded(classVersion.get(here) ?? null);
    // javac's enum-switch helper: every field read sits in try/catch NoSuchFieldError
    const switchMap = cf.fields.some(f => f.name.startsWith('$SwitchMap$'));

    for (const t of refTypes(cf)) {
      if (own.has(t)) continue;
      const v = VERSIONED.exec(t);
      if (v) {
        let s = tokens.get(v[1]!);
        if (!s) tokens.set(v[1]!, (s = new Set()));
        s.add(here);
        continue;
      }
      if (skip) continue;
      if (INTERNAL.test(t)) { internals.add(here); continue; }
      if (!isApi(t)) continue;
      if (api.has(t)) { bump(seenOnce(t, a => a.has(t))); continue; }
      const vs = presence(a => a.has(t));
      bump(vs[0]);
      if (vs.length || !hist.length) missing.push({ code: 'MISSING_CLASS', sym: t, text: `${dotted(t)} does not exist in ${target}.`, vs, here, soft: false });
      else if (opts.legacyClasses?.has(t)) legacy.push({ sym: t, here, text: dotted(t) });
      else if (SERVER_API.test(t)) { implClasses.add(t); internals.add(here); }
    }
    if (skip) continue;

    for (const r of cf.memberRefs) {
      const owner = r.owner.startsWith('[') ? null : elementType(r.owner);
      if (!owner || !isApi(owner)) continue;
      apiRefs++;
      const c = api.cls(owner);
      if (!c) continue; // reported at class level
      const shown = `${dotted(owner)}.${r.name}`;
      const serverType = SERVER_API.test(owner);
      if (r.kind === 'field') {
        if (switchMap) continue;
        const key = `${r.name}:${r.desc}`;
        const has = (a: Api) => a.resolve(owner, 'field', key) === 'found';
        if (api.resolve(owner, 'field', key) !== 'missing') { bump(seenOnce(`${owner}.${key}`, has)); continue; }
        const vs = presence(has);
        add('warning', 'MISSING_FIELD', `${owner}.${key}`, `${shown} is gone in ${target}.${story(vs)} If it was renamed, the server may remap it at load; otherwise NoSuchFieldError.`, here);
        continue;
      }
      const sym = `${owner}.${r.name}${r.desc}`;
      if (r.kind === 'method' && c.k === 'i') {
        if (serverType) add('warning', 'REWRITTEN', owner, `${dotted(owner)} was a class or enum when the plugin was built and is an interface in ${target}. The server rewrites calls for the types it converted; anything else throws IncompatibleClassChangeError.`, here);
        else add(switchMap ? 'warning' : 'error', 'CLASS_KIND', sym, `${dotted(owner)} was a class when the plugin was built and is an interface in ${target}: IncompatibleClassChangeError when this runs.`, here);
        continue;
      }
      if (r.kind === 'imethod' && c.k !== 'i') {
        // built against a newer API where the type became an interface, and claims to support this version
        const asSeen = presence(a => a.cls(owner)?.k === 'i');
        const declared = jar.descriptor?.apiVersion;
        if (asSeen.length && compareVersions(asSeen[0]!, target) > 0 && (!declared || compareVersions(declared, target) <= 0))
          add('warning', 'NEWER_API', owner, `${dotted(owner)} is an interface from ${asSeen[0]} on, which is what the plugin was built against; on ${target} it is a class, so these calls fail unless the plugin takes another path on older servers.`, here);
        else
          add(switchMap ? 'warning' : 'error', 'CLASS_KIND', sym, `${dotted(owner)} was an interface when the plugin was built and is a class in ${target}: IncompatibleClassChangeError when this runs.`, here);
        continue;
      }
      const key = r.name + r.desc;
      const has = (a: Api) => a.resolve(owner, 'method', key) === 'found';
      if (api.resolve(owner, 'method', key) !== 'missing') { bump(seenOnce(sym, has)); continue; }
      if (ENUM_METHODS.has(r.name) && c.k !== 'e' && serverType) {
        add('warning', 'REWRITTEN', sym, `${shown}() is an enum method, and ${dotted(owner)} is no longer an enum in ${target}. The server rewrites this for the types it converted.`, here);
        continue;
      }
      const vs = presence(has);
      bump(vs[0]);
      if (hist.length && !vs.length)
        legacy.push({ sym, here, text: javaSignature(owner, r.name, r.desc) });
      else if (SPIGOT_EXT.test(owner))
        add('warning', 'SPIGOT_ONLY', sym, `${javaSignature(owner, r.name, r.desc)} does not exist in Paper ${target}${vs.length ? ` (last seen in ${vs.at(-1)})` : ''}. It is Spigot-only API: fine if the plugin skips it on Paper, as most do, NoSuchMethodError if not.`, here);
      else missing.push({ code: 'MISSING_METHOD', sym, text: `${javaSignature(owner, r.name, r.desc)} does not exist in ${target}.`, vs, here, soft: switchMap });
    }

    reflection(cf, add, { target, unrelocated });
  }

  const declared = jar.descriptor?.apiVersion;
  for (const m of missing) {
    const last = m.vs.at(-1), first = m.vs[0];
    const what = m.code === 'MISSING_CLASS' ? 'NoClassDefFoundError' : 'NoSuchMethodError';
    if (last && compareVersions(last, target) < 0 && compareVersions(last, baseline) < 0)
      add('info', 'LEGACY_CALL', m.sym, `${m.text} Last seen in ${last}, but the plugin was built against ${baseline} or newer, where it was already gone: shaded-library or version-guarded code.`, m.here);
    else if (first && compareVersions(first, target) > 0 && (!declared || compareVersions(declared, target) <= 0))
      add('warning', 'NEWER_API', m.sym, `${m.text} It only exists from ${first}. The plugin declares support for ${declared ?? 'older versions'}, so it should check before using it.`, m.here);
    else
      add(m.soft ? 'warning' : 'error', m.code, m.sym, `${m.text}${story(m.vs)} ${what} when this runs.`, m.here);
  }

  // gone before the oldest index: guarded legacy code if the plugin is built for a newer API, else a real risk
  const recent = hist.length > 0 && compareVersions(baseline, hist[0]!.target) > 0;
  for (const l of legacy)
    add(recent ? 'info' : 'warning', 'LEGACY_CALL', l.sym, recent
      ? `${l.text} was removed before ${hist[0]!.target}; the plugin is built against ${baseline} or newer, so this is shaded-library or version-guarded code.`
      : `${l.text} is not in any version from ${hist[0]!.target} to ${hist.at(-1)!.target}: either code the plugin only runs on old servers, or it was built for a much older one.`, l.here);

  if (platforms.size)
    add('info', 'ADAPTERS', [...platforms.keys()].sort().join(', '), `Skipped ${[...platforms.values()].reduce((a, b) => a + b, 0)} classes for other platforms (${[...platforms.keys()].sort().join(', ')}).`);
  const skipped = [...adapters.keys()].filter(v => !loaded(v)).sort(compareVersions);
  if (skipped.length)
    add('info', 'ADAPTERS', skipped.join(', '), `Skipped ${skipped.reduce((n, v) => n + adapters.get(v)!, 0)} classes written for other server versions (${skipped.join(', ')}): the plugin loads them only there.`);

  // Versioned server internals (org.bukkit.craftbukkit.v1_19_R3 and friends)
  if (tokens.size) {
    const tv = parseVersion(target);
    const family = tv[0] === 1 ? `1_${tv[1]}` : null;
    const all = [...tokens.keys()].sort();
    const matching = all.filter(t => t.startsWith(`v${family}_`));
    const classes = [...new Set([...tokens.values()].flatMap(s => [...s]))];
    if (matching.length) {
      const msg = unrelocated
        ? `Uses CraftBukkit/NMS internals for ${matching.join(', ')}. Paper ${target} remaps plugins built for exactly this version at startup; built for another revision of ${tv[0]}.${tv[1]}, they fail to load.`
        : `Uses CraftBukkit/NMS internals for ${matching.join(', ')}: works only if that is exactly the revision of ${target}.`;
      for (const c of classes) add('warning', 'NMS_VERSIONED', matching.join(', '), msg, c);
    } else if (!(unrelocated && internals.size)) {
      const msg = all.length > 1
        ? `Ships adapters for server internals ${all.join(', ')}, none of them for ${target}. Expect a startup error or a disabled feature.`
        : `Built against the server internals of ${all[0]}, which do not exist on ${target}: NoClassDefFoundError.`;
      // several adapters = the plugin picks one at runtime and usually degrades instead of crashing
      for (const c of classes) add(all.length > 1 ? 'warning' : 'error', 'NMS_VERSIONED', all.join(', '), msg, c);
    }
  }
  if (internals.size)
    for (const c of internals)
      add('warning', 'NMS_INTERNAL', 'server internals',
        `Calls server internals directly (${implClasses.size ? [...implClasses].slice(0, 3).map(dotted).join(', ') + ', ' : ''}net.minecraft or CraftBukkit). They change with every Minecraft release, so this part only works if the plugin was built for ${target}.`, c);

  if (javaMajor > index.javaMajor)
    add('error', 'JAVA_VERSION', String(javaMajor),
      `Compiled for Java ${javaOf(javaMajor)}; ${target} servers run on Java ${javaOf(index.javaMajor)}: UnsupportedClassVersionError unless the server runs a newer Java.`);

  const d = jar.descriptor;
  if (!d) add('warning', 'NOT_A_PLUGIN', 'plugin.yml', 'No plugin.yml or paper-plugin.yml: the server will not load this jar as a plugin.');
  else {
    if (d.error) add('error', 'NOT_A_PLUGIN', d.file, `${d.file} is not valid YAML: ${d.error}`);
    if (!d.apiVersion)
      add('warning', 'LEGACY_PLUGIN', 'api-version', 'No api-version: the server loads it in legacy (pre-1.13) mode, with slower startup and old material names.');
    else if (compareVersions(d.apiVersion, target) > 0)
      add('error', 'API_VERSION', d.apiVersion, `Declares api-version ${d.apiVersion}, newer than ${target}: the server refuses to load it.`);
    if (d.depend.length)
      add('info', 'DEPENDS', d.depend.join(', '), 'Needs these plugins installed: check them on the same version too.');
  }
  for (const e of jar.parseErrors.slice(0, 3)) add('info', 'PARSE_ERROR', e, 'Could not read this class; it was skipped.');

  const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  const findings = [...found.values()].sort((a, b) => order[a.severity] - order[b.severity] || a.code.localeCompare(b.code) || a.symbol.localeCompare(b.symbol));
  const verdict: Verdict = findings.some(f => f.severity === 'error') ? 'breaks' : findings.some(f => f.severity === 'warning') ? 'test' : 'works';

  return {
    target,
    verdict,
    plugin: { name: d?.name, version: d?.version, main: d?.main, apiVersion: d?.apiVersion, descriptor: d?.file, javaMajor },
    findings,
    stats: { classes: jar.classes.length, apiRefs },
  };
}

type Add = (severity: Severity, code: Code, symbol: string, message: string, cls?: string) => void;

/** Reflection and version-string parsing: invisible to symbol checks, a classic way to break. */
function reflection(cf: ClassFile, add: Add, ctx: { target: string; unrelocated: boolean }) {
  const refs = new Set(cf.memberRefs.map(r => `${r.owner}.${r.name}`));
  const splits = refs.has('java/lang/String.split');
  const readsPackage = refs.has('java/lang/Class.getPackage') || refs.has('java/lang/Package.getName') || refs.has('java/lang/Class.getPackageName');
  const reflective = cf.strings.some(s => s.startsWith('org.bukkit.craftbukkit') || s.startsWith('net.minecraft.server'));

  if (reflective && readsPackage && splits && ctx.unrelocated)
    add('warning', 'REFLECTION', 'craftbukkit package version',
      `Builds class names from the CraftBukkit package version. Since 1.20.5 that package has no version in it, and the usual split(".")[3] throws ArrayIndexOutOfBoundsException.`, cf.name);
  else if (reflective)
    add('info', 'REFLECTION', 'server internals by name',
      'Looks up server internals by name through reflection: not checkable statically, test it.', cf.name);

  const readsVersion = ['org/bukkit/Bukkit', 'org/bukkit/Server'].some(o =>
    ['getBukkitVersion', 'getVersion', 'getMinecraftVersion'].some(m => refs.has(`${o}.${m}`)));
  const parsesInt = refs.has('java/lang/Integer.parseInt') || refs.has('java/lang/Integer.valueOf');
  if (readsVersion && splits && parsesInt && (parseVersion(ctx.target)[0] ?? 0) >= 26)
    add('warning', 'VERSION_PARSE', 'server version string',
      `Parses the server version number. From 26.1 Minecraft versions no longer start with "1.", so code that reads the second number as the minor version gets it wrong.`, cf.name);
}
