import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { Graph } from './graph.js';
import { fromPackageLock, fromPnpmLock, fromYarnLock, fromPackageJson } from './resolve/npm.js';
import { fromUvLock, fromPoetryLock, fromPipfileLock, fromFlatList, fromPyproject, readRequirements } from './resolve/python.js';
import { nearestTree, latestVersion } from './resolve/depsdev.js';
import { collect } from './collect.js';
import { evaluate, verdictOf, reputation, ownReputation, SEVERITIES } from './rules.js';

const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', 'env', '__pycache__', 'dist', 'build', '.next', '.tox', 'site-packages', 'vendor', '.cache', 'target']);
const NPM_FILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'];
const PY_LOCKS = ['uv.lock', 'poetry.lock', 'Pipfile.lock'];
const text = (f) => readFile(f, 'utf8');
const maybe = (f) => text(f).catch(() => '');

export async function discover(root, maxDepth = 4) {
  const found = [];
  const info = await stat(root);
  if (info.isFile()) return [{ file: root, type: path.basename(root) }];
  const walk = async (dir, depth, npmCovered) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
    const npmLock = NPM_FILES.find((f) => names.has(f));
    if (npmLock) found.push({ file: path.join(dir, npmLock), type: npmLock });
    else if (names.has('package.json') && !npmCovered) found.push({ file: path.join(dir, 'package.json'), type: 'package.json' });
    const pyLock = PY_LOCKS.find((f) => names.has(f));
    if (pyLock) found.push({ file: path.join(dir, pyLock), type: pyLock });
    else {
      const reqs = [...names].filter((f) => /^requirements([-_.].*)?\.txt$/.test(f));
      if (reqs.length) for (const f of reqs) found.push({ file: path.join(dir, f), type: 'requirements.txt' });
      else if (names.has('pyproject.toml')) found.push({ file: path.join(dir, 'pyproject.toml'), type: 'pyproject.toml' });
    }
    if (depth >= maxDepth) return;
    for (const e of entries) {
      if (e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith('.')) await walk(path.join(dir, e.name), depth + 1, npmCovered || !!npmLock || names.has('package.json'));
    }
  };
  await walk(root, 0, false);
  return found;
}

export async function resolveManifest({ file, type }) {
  const dir = path.dirname(file);
  if (/^requirements.*\.txt$/.test(type)) type = 'requirements.txt';
  switch (type) {
    case 'package-lock.json':
    case 'npm-shrinkwrap.json': return fromPackageLock(JSON.parse(await text(file)));
    case 'pnpm-lock.yaml': return fromPnpmLock(await text(file));
    case 'yarn.lock': return fromYarnLock(await text(file), JSON.parse((await maybe(path.join(dir, 'package.json'))) || '{}'));
    case 'package.json': {
      const pkg = JSON.parse(await text(file));
      if (!['dependencies', 'devDependencies', 'optionalDependencies'].some((k) => Object.keys(pkg[k] || {}).length)) return new Graph();
      return fromPackageJson(file);
    }
    case 'uv.lock': return fromUvLock(await text(file));
    case 'poetry.lock': return fromPoetryLock(await text(file), await maybe(path.join(dir, 'pyproject.toml')));
    case 'Pipfile.lock': return fromPipfileLock(JSON.parse(await text(file)));
    case 'requirements.txt': return fromFlatList(await readRequirements(file));
    case 'pyproject.toml': return fromPyproject(await text(file));
    default: throw new Error(`don't know how to read ${path.basename(file)}`);
  }
}

// "express", "express@4.18.2", "npm:express", "pypi:requests==2.31.0"
export async function resolveSpec(spec) {
  let eco = 'npm';
  let rest = spec;
  const m = spec.match(/^(npm|pypi|pip):(.*)$/i);
  if (m) {
    eco = m[1].toLowerCase() === 'npm' ? 'npm' : 'pypi';
    rest = m[2];
  }
  let name = rest;
  let version;
  const eq = rest.indexOf('==');
  const at = rest.lastIndexOf('@');
  if (eq > 0) [name, version] = [rest.slice(0, eq), rest.slice(eq + 2)];
  else if (at > 0) [name, version] = [rest.slice(0, at), rest.slice(at + 1)];
  const g = new Graph();
  version ||= await latestVersion(eco, name);
  if (!version) {
    g.addRoot(g.add({ eco, name, version: 'unknown' }));
    return g;
  }
  const tree = await nearestTree(eco, name, version);
  if (!tree) {
    g.addRoot(g.add({ eco, name, version, treeUnknown: true }));
    return g;
  }
  if (tree.approximatedFrom) {
    tree.nodes[0].version = version;
    g.note = `deps.dev has not indexed ${version} yet; the dependency tree is taken from ${tree.approximatedFrom}.`;
  }
  const ids = tree.nodes.map((n) => g.add({ eco, name: n.name, version: n.version }));
  for (const [a, b] of tree.edges) g.link(ids[a], ids[b]);
  g.addRoot(ids[0]);
  return g;
}

// A package nobody has heard of is still from a known publisher when it sits in the npm scope of an
// established package, or shares both a maintainer account and a repository with one.
function vouch(unique, meta, cfg) {
  const scopes = new Map();
  const pairs = new Map();
  const usable = (n) => n.eco === 'npm' && n.source === 'registry' && meta.get(n.id).registry && !meta.get(n.id).registry.notFound;
  for (const n of unique.values()) {
    if (!usable(n) || ownReputation(n, meta.get(n.id), cfg) !== 'established') continue;
    const r = meta.get(n.id).registry;
    if (n.name[0] === '@') scopes.set(n.name.split('/')[0], n.name);
    if (r.repo) for (const m of r.maintainers) pairs.set(`${m}|${r.repo}`, n.name);
  }
  for (const n of unique.values()) {
    if (!usable(n)) continue;
    const m = meta.get(n.id);
    const scope = n.name[0] === '@' && scopes.get(n.name.split('/')[0]);
    const twin = m.registry.repo && m.registry.maintainers.map((x) => pairs.get(`${x}|${m.registry.repo}`)).find(Boolean);
    if (scope && scope !== n.name) m.vouchedBy = `same npm scope as ${scope}`;
    else if (twin && twin !== n.name) m.vouchedBy = `same maintainer and repository as ${twin}`;
  }
}

const rank = (s) => SEVERITIES.indexOf(s);

export async function audit(targets, cfg, { prodOnly = false, onProgress } = {}) {
  for (const t of targets) t.graph.analyze();
  const unique = new Map();
  for (const t of targets) for (const n of t.graph.nodes.values()) if (!prodOnly || n.prod) unique.set(n.id, unique.get(n.id) || n);
  for (const t of targets) for (const n of t.graph.nodes.values()) if (unique.has(n.id) && n.hasInstallScript) unique.get(n.id).hasInstallScript = true;
  const meta = await collect([...unique.values()], cfg, onProgress);
  const now = Date.now();
  vouch(unique, meta, cfg);
  const judged = new Map();
  for (const [id, n] of unique) {
    const m = meta.get(id);
    const allowed = cfg.allow?.[id] ?? cfg.allow?.[`${n.eco}:${n.name}`];
    const findings = evaluate(n, m, cfg, now).sort((a, b) => rank(a.severity) - rank(b.severity));
    const r = m.registry || {};
    judged.set(id, {
      findings,
      verdict: allowed ? 'ok' : verdictOf(findings),
      allowed: allowed || undefined,
      facts: {
        reputation: n.source === 'registry' && m.registry && !r.notFound ? reputation(n, m, cfg) + (m.vouchedBy && reputation(n, m, cfg) !== ownReputation(n, m, cfg) ? ` (${m.vouchedBy})` : '') : null,
        weeklyDownloads: m.weeklyDownloads ?? null,
        dependents: m.dependents ?? null,
        pypiRank: m.pypiRank ?? null,
        stars: m.project?.stars ?? null,
        scorecard: m.project?.scorecard ?? null,
        repo: r.repo || null,
        maintainers: r.maintainers || [],
        created: r.created || null,
        lastPublish: r.lastPublish || null,
        versionPublished: r.versionPublished || null,
        latest: r.latest || null,
      },
    });
  }
  const projects = targets.map((t) => {
    const g = t.graph;
    const nodes = [...g.nodes.values()].filter((n) => unique.has(n.id) && (!prodOnly || n.prod));
    const packages = nodes.map((n) => ({ id: n.id, eco: n.eco, name: n.name, version: n.version, prod: n.prod, direct: n.direct, path: n.path, ...judged.get(n.id) }));
    const verdicts = new Map(packages.map((p) => [p.id, p.verdict]));
    const count = (ids) => {
      const c = { total: 0, block: 0, review: 0, ok: 0 };
      for (const id of ids) if (verdicts.has(id)) c.total++, c[verdicts.get(id)]++;
      return c;
    };
    const roots = [...g.roots].filter(([id]) => verdicts.has(id)).map(([id, kind]) => ({ id, kind, own: verdicts.get(id), ...count(g.reach([id]).keys()) }));
    roots.sort((a, b) => b.block - a.block || b.review - a.review || a.id.localeCompare(b.id));
    packages.sort((a, b) => rank(a.findings[0]?.severity ?? 'x') - rank(b.findings[0]?.severity ?? 'x') || Number(b.prod) - Number(a.prod) || a.id.localeCompare(b.id));
    return { label: t.label, type: t.type, note: g.note, error: t.error, summary: count(verdicts.keys()), roots, packages };
  });
  return { generatedAt: new Date(now).toISOString(), config: cfg, projects };
}
