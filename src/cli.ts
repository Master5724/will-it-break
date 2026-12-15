#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gunzipSync, strFromU8 } from 'fflate';
import type { ApiIndex } from './core/apiindex.js';
import { readJar } from './core/jar.js';
import { check, VERDICT_LABEL, type Report } from './core/checks.js';

interface Manifest { generated: string; targets: { target: string; javaMajor: number; preview?: string }[]; packages: string[]; legacyClasses?: string[] }

const INDEXES = join(import.meta.dirname, '..', 'indexes');
const HELP = `will-it-break: will your Paper/Spigot plugins break on another Minecraft version?

Usage:
  will-it-break <plugin.jar | plugins-folder>... [--target <version>] [--json]

Options:
  --target, -t   Minecraft version to check against (default: newest).
                 A prefix works ("1.21" = newest 1.21.x). "all" checks every one.
                 Several: --target 1.21.4,26.4
  --json         Machine-readable output
  --verbose, -v  List every class involved, not just the first few
  --list         Show the versions this build knows

Exit code: 0 = nothing breaks, 2 = at least one plugin will break, 1 = usage error.
Everything runs locally; nothing is uploaded.`;

const fail = (msg: string): never => { console.error(msg); process.exit(1); };

function parseArgs(argv: string[]) {
  const o = { paths: [] as string[], target: '', json: false, verbose: false, list: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--target' || a === '-t') o.target = argv[++i] ?? fail('--target needs a version');
    else if (a.startsWith('--target=')) o.target = a.slice(9);
    else if (a === '--json') o.json = true;
    else if (a === '--verbose' || a === '-v') o.verbose = true;
    else if (a === '--list') o.list = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a.startsWith('-')) fail(`Unknown option ${a}\n\n${HELP}`);
    else o.paths.push(a);
  }
  return o;
}

function pickTargets(manifest: Manifest, spec: string): string[] {
  const all = manifest.targets.map(t => t.target);
  if (!spec) return [all.at(-1)!];
  if (spec === 'all') return all;
  return spec.split(',').map(s => s.trim()).map(s => {
    if (all.includes(s)) return s;
    const hit = all.filter(t => t.startsWith(s + '.')).at(-1);
    return hit ?? fail(`No index for ${s}. Known versions: ${all.join(', ')}`);
  });
}

function jarsIn(paths: string[]): string[] {
  const out: string[] = [];
  for (const p of paths) {
    if (!existsSync(p)) fail(`Not found: ${p}`);
    if (statSync(p).isDirectory())
      out.push(...readdirSync(p).filter(f => f.toLowerCase().endsWith('.jar')).sort().map(f => join(p, f)));
    else out.push(p);
  }
  if (!out.length) fail('No .jar files found.');
  return out;
}

const loadIndex = (target: string): ApiIndex =>
  JSON.parse(strFromU8(gunzipSync(new Uint8Array(readFileSync(join(INDEXES, `${target}.json.gz`)))))) as ApiIndex;

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const VERDICT_COLOR = { works: '32', test: '33', breaks: '31' } as const;
const MARK = { error: paint('31', 'x'), warning: paint('33', '!'), info: paint('2', 'i') } as const;
const dotted = (s: string) => s.replaceAll('/', '.');

function printReport(file: string, r: Report, verbose: boolean) {
  const name = r.plugin.name ? `${r.plugin.name}${r.plugin.version ? ' ' + r.plugin.version : ''}` : basename(file);
  console.log(`\n${paint('1', name)}  on ${r.target}: ${paint(VERDICT_COLOR[r.verdict] + ';1', VERDICT_LABEL[r.verdict])}`);
  for (const f of r.findings) {
    const where = f.classes.length
      ? paint('2', `  in ${(verbose ? f.classes : f.classes.slice(0, 2)).map(dotted).join(', ')}${f.count > (verbose ? f.classes.length : 2) ? ` +${f.count - (verbose ? f.classes.length : 2)} more` : ''}`)
      : '';
    console.log(`  ${MARK[f.severity]} ${f.message}${where}`);
  }
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) { console.log(HELP); return; }
  const manifest = JSON.parse(readFileSync(join(INDEXES, 'manifest.json'), 'utf8')) as Manifest;
  if (o.list) { for (const t of manifest.targets) console.log(`${t.target}  (Java ${t.javaMajor - 44}${t.preview ? `, ${t.preview}` : ''})`); return; }
  if (!o.paths.length) { console.log(HELP); process.exit(1); }

  const targets = pickTargets(manifest, o.target);
  const jars = jarsIn(o.paths).map(f => ({ file: f, jar: readJar(new Uint8Array(readFileSync(f))) }));
  const knownPackages = new Set(manifest.packages);
  const legacyClasses = new Set(manifest.legacyClasses ?? []);
  const results: { file: string; reports: Report[] }[] = jars.map(j => ({ file: j.file, reports: [] }));
  // every version is loaded so a missing symbol can be dated (removed in X, added in Y)
  const history = manifest.targets.map(t => loadIndex(t.target));
  for (const t of targets) {
    const index = history.find(h => h.target === t)!;
    jars.forEach((j, i) => results[i]!.reports.push(check(j.jar, index, { knownPackages, history, legacyClasses })));
  }

  const breaks = results.some(r => r.reports.some(x => x.verdict === 'breaks'));
  if (!o.json)
    for (const t of manifest.targets.filter(m => m.preview && targets.includes(m.target)))
      console.log(paint('2', `${t.target} is indexed from Paper's ${t.preview}: no stable build yet, its API can still change.`));
  if (o.json) {
    console.log(JSON.stringify(results.map(r => ({ file: basename(r.file), reports: r.reports })), null, 2));
  } else if (targets.length === 1) {
    for (const r of results) printReport(r.file, r.reports[0]!, o.verbose);
    if (results.length > 1) {
      const n = (v: Report['verdict']) => results.filter(r => r.reports[0]!.verdict === v).length;
      console.log(`\n${results.length} plugins on ${targets[0]}: ${paint('32', n('works') + ' probably work')}, ${paint('33', n('test') + ' need testing')}, ${paint('31', n('breaks') + ' will break')}`);
    }
  } else {
    // one row per plugin, one column per version
    const w = Math.max(6, ...results.map(r => (r.reports[0]!.plugin.name ?? basename(r.file)).length));
    const short = { works: 'ok', test: 'test', breaks: 'BREAKS' } as const;
    console.log('\n' + 'plugin'.padEnd(w) + targets.map(t => '  ' + t.padEnd(8)).join(''));
    for (const r of results) {
      const name = (r.reports[0]!.plugin.name ?? basename(r.file)).padEnd(w);
      console.log(name + r.reports.map(x => '  ' + paint(VERDICT_COLOR[x.verdict], short[x.verdict].padEnd(8))).join(''));
    }
    console.log(paint('2', '\nDetails: run again with a single --target.'));
  }
  process.exit(breaks ? 2 : 0);
}

main().catch(e => fail(String(e?.stack ?? e)));
