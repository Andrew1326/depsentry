import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Graph, pypiName } from '../graph.js';
import { pool } from '../http.js';
import { nearestTree, latestVersion } from './depsdev.js';

export function parseRequirement(raw) {
  let line = raw.replace(/\s+#.*$/, '').replace(/\s*\\$/, '').replace(/\s--hash[= ]\S+/g, '').trim();
  if (!line || line[0] === '#') return null;
  const inc = line.match(/^(?:-r|--requirement)[ =]\s*(\S+)/);
  if (inc) return { include: inc[1] };
  const editable = line.match(/^(?:-e|--editable)\s+(.*)$/);
  if (editable) line = editable[1];
  else if (line[0] === '-') return null;
  const egg = line.match(/^(?:git\+|hg\+|svn\+|https?:)\S+?(?:#egg=([\w.-]+))?$/);
  if (egg) return { name: egg[1] || line.replace(/^.*\/([^/@#]+?)(?:\.git)?(?:@[^#]*)?(?:#.*)?$/, '$1'), url: line };
  const direct = line.match(/^([\w.-]+)\s*(?:\[[^\]]*\])?\s*@\s*(\S+)/);
  if (direct) return { name: direct[1], url: direct[2] };
  if (/^[./]/.test(line)) return null;
  const m = line.split(';')[0].match(/^([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/);
  if (!m) return null;
  const constraint = m[2].trim();
  return { name: m[1], pinned: constraint.match(/^={2,3}\s*([^\s,*]+)$/)?.[1], constraint };
}

export async function readRequirements(file, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  const out = [];
  for (const line of (await readFile(file, 'utf8')).split('\n')) {
    const r = parseRequirement(line);
    if (r?.include) out.push(...(await readRequirements(path.resolve(path.dirname(file), r.include), seen).catch(() => [])));
    else if (r) out.push(r);
  }
  return out;
}

// A flat list carries no edges, so the tree comes from deps.dev's resolution of each listed package.
export async function fromFlatList(reqs) {
  const g = new Graph();
  const listed = new Map();
  await pool(reqs, 8, async (r) => {
    const name = pypiName(r.name);
    if (r.url) {
      listed.set(name, g.add({ eco: 'pypi', name, version: 'url', source: /^git\+|\.git/.test(r.url) ? 'git' : 'url', resolved: r.url }));
      return;
    }
    const version = r.pinned || (await latestVersion('pypi', name).catch(() => null));
    listed.set(name, g.add({ eco: 'pypi', name, version: version || 'unknown', unpinned: r.pinned ? undefined : r.constraint || 'any version' }));
  });
  const hasParent = new Set();
  await pool([...listed], 8, async ([name, id]) => {
    const node = g.nodes.get(id);
    if (node.source !== 'registry' || node.version === 'unknown') return;
    const tree = await nearestTree('pypi', name, node.version);
    if (!tree) {
      node.treeUnknown = true;
      return;
    }
    const ids = tree.nodes.map((n, i) => {
      const nn = pypiName(n.name);
      if (i === 0) return id;
      return listed.get(nn) ?? g.add({ eco: 'pypi', name: nn, version: n.version, inferred: true });
    });
    for (const [a, b] of tree.edges) {
      g.link(ids[a], ids[b]);
      if (ids[a] === id && ids[b] !== id && listed.has(pypiName(tree.nodes[b].name))) hasParent.add(ids[b]);
    }
  });
  const roots = [...listed.values()].filter((id) => !hasParent.has(id));
  for (const id of roots.length ? roots : listed.values()) g.addRoot(id);
  return g;
}

function tomlPackages(text) {
  return text.split(/^\[\[package\]\]\s*$/m).slice(1).map((block) => {
    const head = block.split(/^\[/m)[0];
    const str = (k) => head.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, 'm'))?.[1];
    return { block, head, name: str('name'), version: str('version') };
  });
}

export function fromUvLock(text) {
  const g = new Graph();
  const pkgs = tomlPackages(text);
  const byName = new Map();
  for (const p of pkgs) {
    const src = p.head.match(/^source\s*=\s*\{(.*)\}/m)?.[1] || '';
    p.local = /\b(virtual|editable|directory)\s*=/.test(src);
    if (!p.name || p.local) continue;
    const source = /\bgit\s*=/.test(src) ? { source: 'git', resolved: src } : /\b(url|path)\s*=/.test(src) ? { source: 'url', resolved: src } : /registry\s*=\s*"https:\/\/(pypi\.org|files\.pythonhosted\.org)/.test(src) || !src ? {} : { source: 'custom-registry', resolved: src.match(/"([^"]+)"/)?.[1] };
    p.id = g.add({ eco: 'pypi', name: p.name, version: p.version || 'unknown', ...source });
    (byName.get(pypiName(p.name)) ?? byName.set(pypiName(p.name), []).get(pypiName(p.name))).push(p);
  }
  const refs = (section) => [...section.matchAll(/\{\s*name\s*=\s*"([^"]+)"(?:[^}]*?\bversion\s*=\s*"([^"]+)")?/g)].map(([, name, version]) => {
    const cands = byName.get(pypiName(name)) || [];
    return (cands.find((c) => c.version === version) || cands[0])?.id;
  }).filter(Boolean);
  const arrays = (block, re) => [...block.matchAll(re)].map((m) => m[1]);
  for (const p of pkgs) {
    const prod = arrays(p.block, /^dependencies\s*=\s*\[([\s\S]*?)^\]/gm).concat(arrays(p.block, /^\[package\.optional-dependencies\]([\s\S]*?)(?=^\[|$(?![\s\S]))/gm));
    const dev = arrays(p.block, /^\[package\.dev-dependencies\]([\s\S]*?)(?=^\[|$(?![\s\S]))/gm);
    if (p.local) {
      for (const s of prod) for (const id of refs(s)) g.addRoot(id, 'prod');
      for (const s of dev) for (const id of refs(s)) g.addRoot(id, 'dev');
    } else if (p.id) {
      for (const s of prod) for (const id of refs(s)) g.link(p.id, id);
    }
  }
  if (!g.roots.size) rootless(g);
  return g;
}

function rootless(g) {
  const incoming = new Set([...g.nodes.values()].flatMap((n) => [...n.deps]));
  for (const id of g.nodes.keys()) if (!incoming.has(id)) g.addRoot(id);
}

export function fromPoetryLock(text, pyproject = '') {
  const g = new Graph();
  const pkgs = tomlPackages(text);
  const byName = new Map();
  for (const p of pkgs) {
    if (!p.name) continue;
    const srcBlock = p.block.match(/^\[package\.source\]([\s\S]*?)(?=^\[|$(?![\s\S]))/m)?.[1] || '';
    const type = srcBlock.match(/^type\s*=\s*"([^"]+)"/m)?.[1];
    const source = !type ? {} : type === 'git' ? { source: 'git', resolved: srcBlock.match(/^url\s*=\s*"([^"]+)"/m)?.[1] } : type === 'legacy' ? { source: 'custom-registry', resolved: srcBlock.match(/^url\s*=\s*"([^"]+)"/m)?.[1] } : { source: type === 'directory' || type === 'file' ? 'file' : 'url', resolved: srcBlock.match(/^url\s*=\s*"([^"]+)"/m)?.[1] };
    p.id = g.add({ eco: 'pypi', name: p.name, version: p.version, ...source });
    byName.set(pypiName(p.name), p.id);
  }
  for (const p of pkgs) {
    const deps = p.block.match(/^\[package\.dependencies\]([\s\S]*?)(?=^\[|$(?![\s\S]))/m)?.[1] || '';
    for (const m of deps.matchAll(/^("?)([\w.-]+)\1\s*=/gm)) {
      const id = byName.get(pypiName(m[2]));
      if (id && p.id) g.link(p.id, id);
    }
  }
  for (const [name, kind] of pyprojectDeps(pyproject)) {
    const id = byName.get(pypiName(name));
    if (id) g.addRoot(id, kind);
  }
  if (!g.roots.size) rootless(g);
  return g;
}

export function pyprojectDeps(text) {
  const out = [];
  const section = (re) => text.match(re)?.[1] || '';
  const tableKeys = (body, kind) => {
    for (const m of body.matchAll(/^("?)([\w.-]+)\1\s*=/gm)) if (pypiName(m[2]) !== 'python') out.push([m[2], kind]);
  };
  tableKeys(section(/^\[tool\.poetry\.dependencies\]([\s\S]*?)(?=^\[|$(?![\s\S]))/m), 'prod');
  for (const m of text.matchAll(/^\[tool\.poetry\.group\.[\w-]+\.dependencies\]([\s\S]*?)(?=^\[|$(?![\s\S]))/gm)) tableKeys(m[1], 'dev');
  tableKeys(section(/^\[tool\.poetry\.dev-dependencies\]([\s\S]*?)(?=^\[|$(?![\s\S]))/m), 'dev');
  const project = section(/^\[project\]([\s\S]*?)(?=^\[[a-z]|$(?![\s\S]))/m);
  const arr = project.match(/^dependencies\s*=\s*\[([\s\S]*?)\]/m)?.[1] || '';
  for (const m of arr.matchAll(/["']([^"']+)["']/g)) {
    const r = parseRequirement(m[1]);
    if (r?.name) out.push([r.name, 'prod', r]);
  }
  return out;
}

export function fromPipfileLock(doc) {
  const reqs = [];
  for (const section of ['default', 'develop']) {
    for (const [name, v] of Object.entries(doc[section] || {})) {
      const pinned = String(v.version || '').match(/^==(.+)$/)?.[1];
      reqs.push(v.git ? { name, url: 'git+' + v.git } : { name, pinned, constraint: v.version || '' });
    }
  }
  return fromFlatList(reqs);
}

export async function fromPyproject(text) {
  const reqs = pyprojectDeps(text).filter((d) => d[2]).map((d) => d[2]);
  if (!reqs.length) throw new Error('no [project] dependencies found and no lockfile next to pyproject.toml');
  return fromFlatList(reqs);
}
