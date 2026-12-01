import { cached, getJson } from '../http.js';

const SYS = { npm: 'npm', pypi: 'pypi' };

export function depsDevTree(eco, name, version) {
  return cached(`ddtree:${eco}:${name}@${version}`, async () => {
    const doc = await getJson(`https://api.deps.dev/v3/systems/${SYS[eco]}/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}:dependencies`);
    if (!doc?.nodes) return null;
    return {
      nodes: doc.nodes.map((n) => ({ name: n.versionKey.name, version: n.versionKey.version })),
      edges: doc.edges.map((e) => [e.fromNode, e.toNode]),
    };
  });
}

export async function latestVersion(eco, name) {
  return cached(`latest:${eco}:${name}`, async () => {
    if (eco === 'npm') return (await getJson(`https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`))?.version ?? null;
    return (await getJson(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`))?.info?.version ?? null;
  }, 3600e3);
}

// deps.dev lags a few days behind the registries; fall back to the newest version it has resolved.
export async function nearestTree(eco, name, version) {
  const exact = await depsDevTree(eco, name, version).catch(() => null);
  if (exact) return exact;
  const known = await cached(`ddversions:${eco}:${name}`, async () => {
    const doc = await getJson(`https://api.deps.dev/v3/systems/${SYS[eco]}/packages/${encodeURIComponent(name)}`);
    return (doc?.versions || []).filter((v) => v.publishedAt).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, 8).map((v) => v.versionKey.version);
  }, 3600e3).catch(() => []);
  for (const v of known) {
    const tree = await depsDevTree(eco, name, v).catch(() => null);
    if (tree) return { ...tree, approximatedFrom: v };
  }
  return null;
}
