import { readFile, mkdtemp, copyFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { Graph } from '../graph.js';

const run = promisify(execFile);
const DEP_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies'];

function sourceOf(resolved) {
  if (!resolved) return {};
  if (/^https?:\/\/(registry\.npmjs\.org|registry\.yarnpkg\.com|registry\.npmmirror\.com)\//.test(resolved)) return {};
  if (/^(git[+:]|github:|gitlab:|bitbucket:|ssh:)/.test(resolved) || /codeload\.github\.com/.test(resolved)) return { source: 'git', resolved };
  if (/^(file:|link:|\.{0,2}\/)/.test(resolved)) return { source: 'file', resolved };
  if (/^https?:/.test(resolved)) {
    const host = new URL(resolved).host;
    return /\/-\/[^/]+\.tgz/.test(resolved) ? { source: 'custom-registry', resolved: host } : { source: 'url', resolved };
  }
  return {};
}

export function fromPackageLock(lock) {
  if (!lock.packages) throw new Error('lockfileVersion 1 is not supported — regenerate the lockfile with npm 7 or newer');
  const g = new Graph();
  const pk = lock.packages;
  const ids = new Map();
  for (const [p, e] of Object.entries(pk)) {
    const at = p.lastIndexOf('node_modules/');
    if (at < 0 || e.link || !e.version) continue;
    ids.set(p, g.add({ eco: 'npm', name: e.name || p.slice(at + 13), version: e.version, hasInstallScript: e.hasInstallScript, ...sourceOf(e.resolved) }));
  }
  const lookup = (from, name) => {
    for (let base = from; ; ) {
      const cand = (base ? base + '/' : '') + 'node_modules/' + name;
      if (ids.has(cand)) return ids.get(cand);
      if (pk[cand]?.link) return null;
      if (!base) return null;
      const at = base.lastIndexOf('/node_modules/');
      base = at >= 0 ? base.slice(0, at) : base.startsWith('node_modules/') ? '' : '';
    }
  };
  for (const [p, e] of Object.entries(pk)) {
    const isProject = !p.includes('node_modules/') && !e.link;
    if (isProject) {
      for (const [field, kind] of [['dependencies', 'prod'], ['optionalDependencies', 'prod'], ['peerDependencies', 'prod'], ['devDependencies', 'dev']]) {
        for (const name of Object.keys(e[field] || {})) {
          const id = lookup(p, name);
          if (id) g.addRoot(id, kind);
        }
      }
      continue;
    }
    const from = ids.get(p);
    if (!from) continue;
    for (const field of DEP_FIELDS) {
      for (const name of Object.keys(e[field] || {})) {
        const id = lookup(p, name);
        if (id) g.link(from, id);
      }
    }
  }
  return g;
}

// Just enough YAML for pnpm-lock: nested maps with scalar leaves. Lists and flow values stay raw or are skipped.
export function parseYamlMaps(text) {
  const root = {};
  const stack = [{ indent: -1, obj: root }];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line[0] === '#' || line[0] === '-') continue;
    const indent = raw.search(/\S/);
    let key, rest;
    if (line[0] === "'" || line[0] === '"') {
      const end = line.indexOf(line[0], 1);
      if (end < 0 || line[end + 1] !== ':') continue;
      key = line.slice(1, end);
      rest = line.slice(end + 2).trim();
    } else {
      const m = line.match(/^(.*?):(?:\s+(.*))?$/);
      if (!m) continue;
      key = m[1];
      rest = (m[2] || '').trim();
    }
    while (stack.at(-1).indent >= indent) stack.pop();
    const parent = stack.at(-1).obj;
    if (rest === '') {
      parent[key] = {};
      stack.push({ indent, obj: parent[key] });
    } else {
      parent[key] = rest.replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return root;
}

export function fromPnpmLock(text) {
  const doc = parseYamlMaps(text);
  const major = parseInt(doc.lockfileVersion, 10);
  if (!(major >= 6)) throw new Error(`pnpm lockfileVersion ${doc.lockfileVersion} is not supported (need 6 or newer)`);
  const g = new Graph();
  const meta = doc.packages || {};
  const snaps = doc.snapshots || doc.packages || {};
  const strip = (k) => k.replace(/^\//, '');
  const base = (k) => strip(k).replace(/\(.*$/, '');
  const ids = new Map();
  const metaByBase = new Map(Object.entries(meta).map(([k, v]) => [base(k), v]));
  for (const k of Object.keys(snaps)) {
    const b = base(k);
    const at = b.lastIndexOf('@');
    if (at <= 0) continue;
    const name = b.slice(0, at);
    const version = b.slice(at + 1);
    const m = metaByBase.get(b) || {};
    const res = String(m.resolution || '');
    let src = {};
    if (/type:\s*git|commit:/.test(res) || /^(git|github:)/.test(version)) src = { source: 'git', resolved: version };
    else if (!/^\d/.test(version)) src = { source: /^(file|link):/.test(version) ? 'file' : 'url', resolved: version };
    else {
      const tar = res.match(/tarball:\s*([^,}\s]+)/)?.[1];
      if (tar) src = sourceOf(tar);
    }
    ids.set(strip(k), g.add({ eco: 'npm', name, version, hasInstallScript: m.requiresBuild === 'true', ...src }));
  }
  const ref = (name, value) => {
    if (typeof value === 'object') value = value.version;
    if (!value || /^(link|workspace):/.test(value)) return null;
    const key = /^@?[^@(]+@/.test(value) ? value : `${name}@${value}`;
    return ids.get(strip(key)) ?? null;
  };
  const importers = doc.importers || { '.': doc };
  for (const imp of Object.values(importers)) {
    for (const [field, kind] of [['dependencies', 'prod'], ['optionalDependencies', 'prod'], ['devDependencies', 'dev']]) {
      for (const [name, v] of Object.entries(imp[field] || {})) {
        const id = ref(name, v);
        if (id) g.addRoot(id, kind);
      }
    }
  }
  for (const [k, e] of Object.entries(snaps)) {
    const from = ids.get(strip(k));
    if (!from || typeof e !== 'object') continue;
    for (const field of ['dependencies', 'optionalDependencies']) {
      for (const [name, v] of Object.entries(e[field] || {})) {
        const id = ref(name, v);
        if (id) g.link(from, id);
      }
    }
  }
  return g;
}

export function fromYarnLock(text, pkg) {
  const unq = (s) => s.trim().replace(/^"(.*)"$/, '$1');
  const entries = [];
  let cur = null;
  let section = null;
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim()[0] === '#') continue;
    const indent = raw.search(/\S/);
    const line = raw.trim();
    if (indent === 0) {
      if (!line.endsWith(':')) continue;
      cur = { keys: line.slice(0, -1).split(/,\s*/).map((k) => k.replace(/"/g, '').trim()), deps: [] };
      section = null;
      if (cur.keys[0] !== '__metadata') entries.push(cur);
    } else if (!cur) {
      continue;
    } else if (indent === 2) {
      const m = line.match(/^("[^"]+"|[^\s:]+):?\s*(.*)$/);
      if (!m) continue;
      const key = unq(m[1]);
      section = m[2] === '' && /dependencies$/i.test(key) && key !== 'peerDependencies' ? key : null;
      if (m[2] !== '') cur[key] = unq(m[2]);
    } else if (section) {
      const m = line.match(/^("[^"]+"|[^\s:]+):?\s+(.*)$/);
      if (m) cur.deps.push([unq(m[1]), unq(m[2])]);
    }
  }
  const g = new Graph();
  const byKey = new Map();
  const workspaces = [];
  for (const e of entries) {
    if (!e.version) continue;
    if (/@workspace:/.test(e.resolution || '')) {
      workspaces.push(e);
      continue;
    }
    const first = e.keys[0];
    const name = first.slice(0, first.indexOf('@', 1));
    const res = e.resolved || e.resolution || '';
    const src = e.resolved ? sourceOf(e.resolved.replace(/#.*$/, '')) : /@(npm|patch):/.test(res) || !res ? {} : { source: /git|github/.test(res) ? 'git' : 'url', resolved: res };
    const id = g.add({ eco: 'npm', name, version: e.version, ...src });
    for (const k of e.keys) byKey.set(k, id);
    e.id = id;
  }
  const ref = (name, range) => byKey.get(`${name}@${range}`) ?? byKey.get(`${name}@npm:${range}`) ?? null;
  for (const e of entries) {
    if (!e.id) continue;
    for (const [name, range] of e.deps) {
      const id = ref(name, range);
      if (id) g.link(e.id, id);
    }
  }
  const devNames = new Set(Object.keys(pkg?.devDependencies || {}));
  for (const [field, kind] of [['dependencies', 'prod'], ['optionalDependencies', 'prod'], ['devDependencies', 'dev']]) {
    for (const [name, range] of Object.entries(pkg?.[field] || {})) {
      const id = ref(name, range);
      if (id) g.addRoot(id, kind);
    }
  }
  for (const w of workspaces) {
    for (const [name, range] of w.deps) {
      const id = ref(name, range);
      if (id) g.addRoot(id, devNames.has(name) ? 'dev' : 'prod');
    }
  }
  return g;
}

// No lockfile: let npm resolve the tree without downloading or running anything.
export async function fromPackageJson(file) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'depsentry-'));
  try {
    await copyFile(file, path.join(dir, 'package.json'));
    await run('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--legacy-peer-deps'], { cwd: dir, timeout: 180000 });
    return fromPackageLock(JSON.parse(await readFile(path.join(dir, 'package-lock.json'), 'utf8')));
  } catch (err) {
    throw new Error(`could not resolve ${file} without a lockfile: ${String(err.stderr || err.message).trim().split('\n').slice(-3).join(' ')}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
