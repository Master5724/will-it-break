/*
 * Acceptance run: downloads the newest Paper build of popular plugins that
 * declare support for the newest indexed version (from Modrinth) and checks
 * that none of them gets "Will break" there. A false "Will break" on a plugin
 * that works is the worst thing this tool can say.
 *
 *   npm run acceptance
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, strFromU8 } from 'fflate';
import type { ApiIndex } from '../src/core/apiindex.js';
import { readJar } from '../src/core/jar.js';
import { check, VERDICT_LABEL } from '../src/core/checks.js';

const PLUGINS = ['luckperms', 'placeholderapi', 'worldedit', 'worldguard', 'viaversion', 'chunky', 'tab-was-taken', 'multiverse-core', 'griefprevention', 'discordsrv', 'essentialsx', 'coreprotect', 'spark'];
const ROOT = join(import.meta.dirname, '..');
const DIR = join(ROOT, '.cache', 'acceptance');
const UA = { 'User-Agent': 'will-it-break-acceptance' };

const manifest = JSON.parse(readFileSync(join(ROOT, 'indexes', 'manifest.json'), 'utf8')) as { targets: { target: string }[]; packages: string[]; legacyClasses?: string[] };
const history = manifest.targets.map(t => JSON.parse(strFromU8(gunzipSync(new Uint8Array(readFileSync(join(ROOT, 'indexes', `${t.target}.json.gz`)))))) as ApiIndex);
const target = history.at(-1)!;
mkdirSync(DIR, { recursive: true });

let bad = 0, tested = 0;
for (const slug of PLUGINS) {
  const q = new URLSearchParams({ loaders: '["paper"]', game_versions: `["${target.target}"]` });
  const versions = await (await fetch(`https://api.modrinth.com/v2/project/${slug}/version?${q}`, { headers: UA })).json() as { version_number: string; files: { url: string; primary: boolean }[] }[];
  const v = Array.isArray(versions) ? versions[0] : undefined;
  if (!v) { console.log(`- ${slug}: no build for ${target.target} on Modrinth, skipped`); continue; }
  const file = join(DIR, `${slug}-${v.version_number.replace(/[^\w.+-]/g, '_')}.jar`);
  if (!existsSync(file)) {
    const url = (v.files.find(f => f.primary) ?? v.files[0])!.url;
    writeFileSync(file, new Uint8Array(await (await fetch(url, { headers: UA })).arrayBuffer()));
  }
  const r = check(readJar(new Uint8Array(readFileSync(file))), target, { history, knownPackages: new Set(manifest.packages), legacyClasses: new Set(manifest.legacyClasses ?? []) });
  tested++;
  if (r.verdict === 'breaks') bad++;
  console.log(`${r.verdict === 'breaks' ? 'x' : '+'} ${r.plugin.name ?? slug} ${v.version_number}: ${VERDICT_LABEL[r.verdict]}`);
  if (r.verdict === 'breaks') for (const f of r.findings.filter(x => x.severity === 'error')) console.log(`    ${f.message}`);
}
console.log(`\n${tested} plugins on ${target.target}, ${bad} false "Will break"`);
process.exit(bad ? 1 : 0);
