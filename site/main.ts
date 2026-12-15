import type { ApiIndex } from '../src/core/apiindex.js';
import { readJar, type PluginJar } from '../src/core/jar.js';
import { check, VERDICT_LABEL, type Report } from '../src/core/checks.js';

interface Manifest { targets: { target: string; javaMajor: number; preview?: string }[]; packages: string[]; legacyClasses?: string[] }
interface Row { file: string; jar: PluginJar | null; error?: string; reports: Map<string, Report> }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const drop = $('drop'), status = $('status'), results = $('results'), matrix = $<HTMLTableElement>('matrix'), detail = $('detail');

let manifest: Manifest;
const preview = (target: string) => manifest.targets.find(t => t.target === target)?.preview;
let history: ApiIndex[] = [];
let loading: Promise<void> | null = null;
let rows: Row[] = [];
let selected: { row: number; target: string } | null = null;

const say = (text: string, error = false) => { status.textContent = text; status.classList.toggle('error', error); };
const frame = () => new Promise(r => requestAnimationFrame(() => r(null)));
const dotted = (s: string) => s.replaceAll('/', '.');

async function gunzipJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const stream = res.body!.pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text()) as T;
}

/* The API of every version is needed anyway: a missing symbol is dated against all of them. */
function loadIndexes() {
  loading ??= (async () => {
    manifest = await (await fetch('indexes/manifest.json')).json() as Manifest;
    history = await Promise.all(manifest.targets.map(t => gunzipJson<ApiIndex>(`indexes/${t.target}.json.gz`)));
  })();
  return loading;
}

async function jarsFromDrop(dt: DataTransfer): Promise<File[]> {
  const out: File[] = [];
  const entries = [...dt.items].map(i => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e);
  if (!entries.length) return [...dt.files];
  const file = (e: FileSystemFileEntry) => new Promise<File>((ok, ko) => e.file(ok, ko));
  for (const e of entries) {
    if (e.isFile) out.push(await file(e as FileSystemFileEntry));
    else if (e.isDirectory) {
      // only the jars directly in the folder: plugin data folders hold their own libraries
      const reader = (e as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((ok, ko) => reader.readEntries(ok, ko));
        if (!batch.length) break;
        for (const c of batch) if (c.isFile && c.name.toLowerCase().endsWith('.jar')) out.push(await file(c as FileSystemFileEntry));
      }
    }
  }
  return out;
}

async function run(files: File[]) {
  const jars = files.filter(f => f.name.toLowerCase().endsWith('.jar'))
    .filter(f => !f.webkitRelativePath || f.webkitRelativePath.split('/').length === 2)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!jars.length) { say('No .jar files in what you dropped. Plugins are the .jar files in your server\'s plugins folder.', true); return; }

  say('Loading the Paper API of every version…');
  try { await loadIndexes(); }
  catch (e) { loading = null; say(`Could not load the API indexes (${(e as Error).message}). Reload the page to try again.`, true); return; }

  rows = [];
  for (const f of jars) {
    try { rows.push({ file: f.name, jar: readJar(new Uint8Array(await f.arrayBuffer())), reports: new Map() }); }
    catch (e) { rows.push({ file: f.name, jar: null, error: `Not a readable jar: ${(e as Error).message}`, reports: new Map() }); }
  }
  selected = null;
  results.hidden = false;
  renderMatrix();

  const opts = { history, knownPackages: new Set(manifest.packages), legacyClasses: new Set(manifest.legacyClasses ?? []) };
  for (const index of [...history].reverse()) {
    say(`Checking ${rows.length} plugin${rows.length > 1 ? 's' : ''} against ${index.target}…`);
    await frame();
    rows.forEach((row, i) => {
      if (!row.jar) return;
      row.reports.set(index.target, check(row.jar, index, opts));
      paintCell(i, index.target);
    });
  }
  const newest = history.at(-1)!.target;
  const count = (v: Report['verdict']) => rows.filter(r => r.reports.get(newest)?.verdict === v).length;
  say(`On ${newest}: ${count('works')} probably work, ${count('test')} need testing, ${count('breaks')} will break. Pick a block for the details.`);
  const worst = rows.findIndex(r => r.reports.get(newest)?.verdict === 'breaks');
  show(worst >= 0 ? worst : rows.findIndex(r => r.jar), newest);
}

function renderMatrix() {
  const targets = manifest.targets.map(t => t.target);
  const head = `<thead><tr><th class="plugin" scope="col">Plugin</th>${targets.map((t, i) =>
    `<th scope="col"${i === targets.length - 1 ? ' class="newest"' : ''}>${t}${preview(t) ? ` <small title="Indexed from Paper's ${preview(t)}: no stable build yet">${preview(t)!.split(' ')[0]}</small>` : ''}</th>`).join('')}</tr></thead>`;
  const body = rows.map((r, i) => `<tr><td class="plugin">${esc(r.file)}</td>${targets.map(t =>
    `<td><button class="cell pending" data-row="${i}" data-target="${t}" aria-pressed="false" aria-label="${esc(r.file)} on ${t}: checking" ${r.jar ? '' : 'disabled'}></button></td>`).join('')}</tr>`).join('');
  matrix.innerHTML = head + `<tbody>${body}</tbody>`;
  rows.forEach((r, i) => { if (r.error) matrix.rows[i + 1]!.cells[0]!.innerHTML = `${esc(r.file)} <small>${esc(r.error)}</small>`; });
}

function paintCell(i: number, target: string) {
  const r = rows[i]!.reports.get(target)!;
  const name = r.plugin.name ? `${r.plugin.name}` : rows[i]!.file;
  const cell = matrix.querySelector<HTMLButtonElement>(`button[data-row="${i}"][data-target="${target}"]`)!;
  cell.className = `cell fill ${r.verdict}`;
  cell.setAttribute('aria-label', `${name} on ${target}: ${VERDICT_LABEL[r.verdict]}`);
  cell.title = `${target}: ${VERDICT_LABEL[r.verdict]}`;
  const label = matrix.rows[i + 1]!.cells[0]!;
  if (r.plugin.name) label.innerHTML = `${esc(r.plugin.name)}<small>${esc(r.plugin.version ?? '')}</small>`;
}

function show(i: number, target: string) {
  const row = rows[i];
  const r = row?.reports.get(target);
  if (!row || !r) return;
  selected = { row: i, target };
  matrix.querySelectorAll('button.cell').forEach(b =>
    b.setAttribute('aria-pressed', String(b.getAttribute('data-row') === String(i) && b.getAttribute('data-target') === target)));
  const marks = { error: '×', warning: '!', info: 'i' } as const;
  const java = r.plugin.javaMajor ? `built for Java ${r.plugin.javaMajor - 44}` : '';
  const api = r.plugin.apiVersion ? `api-version ${r.plugin.apiVersion}` : 'no api-version';
  detail.className = `detail ${r.verdict}`;
  detail.innerHTML = `
    <h2>${esc(r.plugin.name ?? row.file)} ${r.plugin.version ? `<small>${esc(r.plugin.version)}</small>` : ''} on Paper ${target}${preview(target) ? ` <small>${preview(target)}</small>` : ''}</h2>
    <p class="verdict ${r.verdict}">${VERDICT_LABEL[r.verdict]}</p>
    <p class="meta">${[java, api, `${r.stats.classes} classes read`].filter(Boolean).join(', ')}</p>
    ${r.findings.length ? `<ul>${r.findings.map(f => `
      <li class="${f.severity}"><span class="mark" aria-label="${f.severity}">${marks[f.severity]}</span>
        <span>${esc(f.message)}${f.classes.length ? `<span class="where">${f.classes.map(c => esc(dotted(c))).join(', ')}${f.count > f.classes.length ? ` and ${f.count - f.classes.length} more` : ''}</span>` : ''}</span></li>`).join('')}</ul>`
      : '<p class="clean">Every API call it makes exists in this version.</p>'}`;
  detail.hidden = false;
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

matrix.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button.cell');
  if (b && !b.classList.contains('pending')) show(Number(b.dataset.row), b.dataset.target!);
});
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', async e => {
  e.preventDefault();
  drop.classList.remove('over');
  if (e.dataTransfer) await run(await jarsFromDrop(e.dataTransfer));
});
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $<HTMLInputElement>('pick-files').click(); } });
for (const id of ['pick-files', 'pick-dir']) {
  const input = $<HTMLInputElement>(id);
  input.addEventListener('change', () => { if (input.files) void run([...input.files]); input.value = ''; });
}
// start downloading the indexes while the user finds their plugins folder
void loadIndexes().catch(() => { loading = null; });
