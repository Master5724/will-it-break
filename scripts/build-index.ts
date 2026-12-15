/*
 * Downloads the real server API jars from the PaperMC maven repository and
 * writes one gzipped symbol index per target into indexes/, plus a manifest.
 *
 *   npm run build-index            all targets
 *   npm run build-index -- 26.3    only some
 *
 * Indexed per target: paper-api and the API libraries it exposes to plugins
 * (adventure, bungeecord-chat, brigadier), at the versions paper-api declares.
 * Downloads are cached in .cache/.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync, strFromU8, strToU8, unzipSync } from 'fflate';
import { parseClass, type ClassFile } from '../src/core/classfile.js';
import { buildIndex, type ApiClass, type ApiIndex } from '../src/core/apiindex.js';

const REPO = 'https://repo.papermc.io/repository/maven-public';
/** Older APIs, read for class names only: tells a long-removed API class from a server internal. */
const HISTORY = [
  { group: 'org.github.paperspigot', artifact: 'paperspigot-api', version: '1.8.8-R0.1-SNAPSHOT' },
  { group: 'com.destroystokyo.paper', artifact: 'paper-api', version: '1.12.2-R0.1-SNAPSHOT' },
  { group: 'com.destroystokyo.paper', artifact: 'paper-api', version: '1.16.5-R0.1-SNAPSHOT' },
  { group: 'io.papermc.paper', artifact: 'paper-api', version: '1.17.1-R0.1-SNAPSHOT' },
  { group: 'io.papermc.paper', artifact: 'paper-api', version: '1.19.4-R0.1-SNAPSHOT' },
];
const SERVER_API = /^(?:org\/bukkit|org\/spigotmc|io\/papermc|com\/destroystokyo)\//;
const TARGETS = ['1.20.4', '1.20.6', '1.21.1', '1.21.4', '1.21.11', '26.1.2', '26.2', '26.3', '26.4'];
/** API libraries whose symbols plugins link against directly */
const API_GROUPS = new Set(['net.kyori', 'net.md-5', 'com.mojang']);

const ROOT = join(import.meta.dirname, '..');
const CACHE = join(ROOT, '.cache');
const OUT = join(ROOT, 'indexes');

const path = (group: string, artifact: string) => `${REPO}/${group.replaceAll('.', '/')}/${artifact}`;

async function get(url: string): Promise<Uint8Array> {
  const file = join(CACHE, url.replace(REPO + '/', '').replace(/[^\w.+-]+/g, '_'));
  // metadata lists new builds, so it is always fetched again
  if (existsSync(file) && !url.endsWith('maven-metadata.xml')) return new Uint8Array(readFileSync(file));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const data = new Uint8Array(await res.arrayBuffer());
  writeFileSync(file, data);
  return data;
}
const text = async (url: string) => new TextDecoder().decode(await get(url));

/** Concrete file base name of a version: snapshots resolve to their latest timestamp. */
async function fileVersion(group: string, artifact: string, version: string): Promise<string> {
  if (!version.endsWith('-SNAPSHOT')) return version;
  const meta = await text(`${path(group, artifact)}/${version}/maven-metadata.xml`);
  const value = /<extension>jar<\/extension>\s*<value>([^<]+)<\/value>/.exec(meta)?.[1]
    ?? /<value>([^<]+)<\/value>/.exec(meta)?.[1];
  if (!value) throw new Error(`no snapshot value for ${artifact}:${version}`);
  return value;
}

async function jarUrl(group: string, artifact: string, version: string, ext = 'jar') {
  return `${path(group, artifact)}/${version}/${artifact}-${await fileVersion(group, artifact, version)}.${ext}`;
}

/**
 * The paper-api version that stands for a target: snapshot for 1.x, latest stable build for 26.x.
 * A 26.x with no stable build yet falls back to its newest alpha/beta build, marked as a preview.
 */
async function paperVersion(target: string): Promise<{ version: string; preview?: string }> {
  if (target.startsWith('1.')) return { version: `${target}-R0.1-SNAPSHOT` };
  const meta = await text(`${path('io.papermc.paper', 'paper-api')}/maven-metadata.xml`);
  const builds = [...meta.matchAll(/<version>([^<]+)<\/version>/g)].map(m => m[1]!)
    .filter(v => v.startsWith(`${target}.build.`))
    .sort((a, b) => parseInt(a.split('.build.')[1]!, 10) - parseInt(b.split('.build.')[1]!, 10));
  const stable = builds.filter(v => v.endsWith('-stable'));
  if (stable.length) return { version: stable.at(-1)! };
  const pre = builds.filter(v => /-(alpha|beta)$/.test(v));
  if (!pre.length) throw new Error(`no paper-api build for ${target}`);
  const v = pre.at(-1)!;
  return { version: v, preview: `${/-(alpha|beta)$/.exec(v)![1]} build ${parseInt(v.split('.build.')[1]!, 10)}` };
}

interface Dep { group: string; module: string; version?: { requires?: string; strictly?: string }; attributes?: Record<string, string> }

type Coord = { group: string; artifact: string; version: string };

/** Direct API-library dependencies from Gradle module metadata, BOM versions filled in. */
async function directDeps(c: Coord): Promise<Coord[]> {
  let module: { variants: { name: string; dependencies?: Dep[] }[] };
  try { module = JSON.parse(await text(await jarUrl(c.group, c.artifact, c.version, 'module'))); }
  catch { return []; } // no Gradle metadata published: stop here
  const deps = module.variants.find(v => v.name === 'apiElements')?.dependencies ?? [];
  const boms = new Map<string, string>();
  for (const d of deps) if (d.attributes?.['org.gradle.category'] === 'platform') boms.set(d.group, d.version?.requires ?? d.version?.strictly ?? '');
  return deps
    .filter(d => API_GROUPS.has(d.group) && d.attributes?.['org.gradle.category'] !== 'platform')
    .filter(d => d.group !== 'com.mojang' || d.module === 'brigadier')
    .map(d => ({ group: d.group, artifact: d.module, version: d.version?.requires ?? d.version?.strictly ?? boms.get(d.group) ?? '' }))
    .filter(d => d.version);
}

/** API libraries reachable from paper-api (adventure-key comes in transitively on 4.x, for one). */
async function apiDeps(version: string): Promise<Coord[]> {
  const out = new Map<string, Coord>();
  const todo = await directDeps({ group: 'io.papermc.paper', artifact: 'paper-api', version });
  while (todo.length) {
    const c = todo.shift()!;
    const key = `${c.group}:${c.artifact}`;
    if (out.has(key)) continue;
    out.set(key, c);
    todo.push(...await directDeps(c));
  }
  return [...out.values()];
}

function classesOf(jar: Uint8Array): ClassFile[] {
  const files = unzipSync(jar, { filter: f => f.name.endsWith('.class') && !f.name.startsWith('META-INF/') });
  return Object.values(files).map(b => parseClass(b));
}

function jdkSupertypes(classes: ClassFile[]): Record<string, ApiClass> {
  const own = new Set(classes.map(c => c.name));
  const wanted = new Set<string>(['java/lang/Object']);
  for (const c of classes)
    for (const t of [c.superName, ...c.interfaces])
      if (t && !own.has(t) && /^javax?\//.test(t)) wanted.add(t);
  const out = execFileSync('java', [join(ROOT, 'scripts', 'JdkDump.java'), ...wanted], { maxBuffer: 64 << 20, encoding: 'utf8' });
  return JSON.parse(out) as Record<string, ApiClass>;
}

async function build(target: string) {
  const { version, preview } = await paperVersion(target);
  const parts = [{ group: 'io.papermc.paper', artifact: 'paper-api', version }, ...await apiDeps(version)];
  const classes: ClassFile[] = [];
  const artifacts: string[] = [];
  let paperMajor = 0;
  for (const p of parts) {
    let jar: Uint8Array;
    try { jar = await get(await jarUrl(p.group, p.artifact, p.version)); }
    catch (e) { console.warn(`  ! ${p.artifact} ${p.version}: ${(e as Error).message}`); continue; }
    const cfs = classesOf(jar);
    if (p.artifact === 'paper-api') paperMajor = Math.max(...cfs.map(c => c.major));
    classes.push(...cfs);
    artifacts.push(`${p.group}:${p.artifact}:${p.version}`);
  }
  const index: ApiIndex = buildIndex(target, artifacts, classes, jdkSupertypes(classes));
  index.javaMajor = paperMajor; // the server's Java is paper-api's, not its libraries'
  const json = JSON.stringify(index);
  writeFileSync(join(OUT, `${target}.json.gz`), gzipSync(strToU8(json), { level: 9 }));
  console.log(`${target}${preview ? ` (${preview})` : ''}: ${Object.keys(index.classes).length} classes, Java ${paperMajor - 44}, ${(json.length / 1e6).toFixed(1)} MB json, from ${artifacts.length} jars`);
  return { target, artifacts, javaMajor: paperMajor, preview, packages: index.packages };
}

mkdirSync(CACHE, { recursive: true });
mkdirSync(OUT, { recursive: true });
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : TARGETS;
const manifestFile = join(OUT, 'manifest.json');
const previous = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) as { targets: { target: string; artifacts: string[]; javaMajor: number; preview?: string }[]; packages: string[] } : { targets: [], packages: [] };
const results = new Map(previous.targets.map(t => [t.target, t]));
const packages = new Set(previous.packages);
for (const t of wanted) {
  const r = await build(t);
  results.set(t, { target: r.target, artifacts: r.artifacts, javaMajor: r.javaMajor, ...(r.preview ? { preview: r.preview } : {}) });
  for (const p of r.packages) packages.add(p);
}
const targets = TARGETS.filter(t => results.has(t)).map(t => results.get(t)!);
const current = new Set<string>();
for (const t of targets) {
  const idx = JSON.parse(strFromU8(gunzipSync(new Uint8Array(readFileSync(join(OUT, `${t.target}.json.gz`)))))) as ApiIndex;
  for (const name of Object.keys(idx.classes)) current.add(name);
}
const legacyClasses = new Set<string>();
for (const h of HISTORY)
  for (const cf of classesOf(await get(await jarUrl(h.group, h.artifact, h.version))))
    if (SERVER_API.test(cf.name) && !current.has(cf.name)) legacyClasses.add(cf.name);
writeFileSync(manifestFile, JSON.stringify({
  generated: new Date().toISOString().slice(0, 10),
  targets,
  packages: [...packages].sort(),
  legacyClasses: [...legacyClasses].sort(),
}, null, 1) + '\n');
console.log(`manifest: ${targets.length} targets, ${packages.size} known API packages, ${legacyClasses.size} API classes removed before ${targets[0]?.target}`);
