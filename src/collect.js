import { cached, cacheGet, cacheSet, getJson, pool, chunk } from './http.js';
import { pypiName } from './graph.js';

const WEEK = 7 * 24 * 3600e3;

export function repoKey(input) {
  let s = typeof input === 'object' && input ? input.url : input;
  if (!s || typeof s !== 'string') return null;
  s = s.trim().replace(/^git\+/, '').replace(/^git@([^:]+):/, 'https://$1/').replace(/^(github|gitlab|bitbucket):/, (_, h) => `https://${h}.${h === 'bitbucket' ? 'org' : 'com'}/`);
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) s = 'https://github.com/' + s;
  const m = s.match(/(github\.com|gitlab\.com|bitbucket\.org)[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/i);
  return m ? `${m[1].toLowerCase()}/${m[2]}/${m[3]}`.toLowerCase() : null;
}

async function npmRegistry(name, version) {
  return cached(`npm:${name}@${version}`, async () => {
    const doc = await getJson(`https://registry.npmjs.org/${name.replace('/', '%2F')}`);
    if (!doc || !doc.versions || !Object.keys(doc.versions).length) return { notFound: true, unpublished: !!doc?.time?.unpublished };
    const time = doc.time || {};
    const published = Object.keys(doc.versions).filter((v) => time[v]).sort((a, b) => time[a].localeCompare(time[b]));
    const v = doc.versions[version];
    const at = published.indexOf(version);
    const before = at > 0 ? published.slice(Math.max(0, at - 10), at) : [];
    const latest = doc['dist-tags']?.latest;
    return {
      created: time.created || time[published[0]],
      lastPublish: time[published.at(-1)],
      versionPublished: time[version] || null,
      latest,
      latestDeprecated: doc.versions[latest]?.deprecated || null,
      versionCount: published.length,
      maintainers: (doc.maintainers || []).map((m) => m.name || m.email).filter(Boolean),
      versionMissing: !v,
      deprecated: v?.deprecated || null,
      publisher: v?._npmUser?.name || null,
      priorPublishers: [...new Set(before.map((p) => doc.versions[p]?._npmUser?.name).filter(Boolean))],
      installScripts: ['preinstall', 'install', 'postinstall'].filter((s) => v?.scripts?.[s]),
      provenance: !!v?.dist?.attestations,
      repo: repoKey(v?.repository ?? doc.repository),
    };
  });
}

async function pypiRegistry(name, version) {
  return cached(`pypi:${name}@${version}`, async () => {
    const doc = await getJson(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`);
    if (!doc) return { notFound: true };
    const uploads = {};
    for (const [ver, files] of Object.entries(doc.releases || {})) {
      const t = files.map((f) => f.upload_time_iso_8601).filter(Boolean).sort()[0];
      if (t) uploads[ver] = { t, yanked: files.length > 0 && files.every((f) => f.yanked), reason: files.find((f) => f.yanked_reason)?.yanked_reason };
    }
    const times = Object.values(uploads).map((u) => u.t).sort();
    const info = doc.info || {};
    const urls = { ...(info.project_urls || {}), home_page: info.home_page };
    const order = Object.keys(urls).sort((a, b) => Number(/source|repo|code|github/i.test(b)) - Number(/source|repo|code|github/i.test(a)));
    const mine = uploads[version];
    return {
      created: times[0] || null,
      lastPublish: times.at(-1) || null,
      versionPublished: mine?.t || null,
      latest: info.version,
      versionCount: times.length,
      maintainers: [...new Set([info.author, info.maintainer, info.author_email?.replace(/\s*<.*$/, '')].filter(Boolean))],
      yanked: mine?.yanked ? mine.reason || 'yanked by the maintainer' : null,
      inactive: (info.classifiers || []).some((c) => /Development Status :: 7 - Inactive/.test(c)),
      installScripts: [],
      repo: order.map((k) => repoKey(urls[k])).find(Boolean) || null,
    };
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Unscoped names go through the bulk endpoint. Scoped ones are only served one at a time,
// at about one request a second, so the caller keeps that list short.
async function npmDownloads(names, paced = [], onProgress = () => {}) {
  const out = new Map();
  const missing = [];
  for (const n of [...names, ...paced]) {
    const hit = await cacheGet(`npmdl:${n}`, WEEK);
    if (hit !== undefined) out.set(n, hit);
    else missing.push(n);
  }
  const save = async (n, v) => {
    out.set(n, v);
    await cacheSet(`npmdl:${n}`, v);
  };
  const url = 'https://api.npmjs.org/downloads/point/last-week/';
  await pool(chunk(missing.filter((n) => n[0] !== '@'), 120), 2, async (group) => {
    try {
      const d = group.length === 1 ? { [group[0]]: await getJson(url + group[0]) } : await getJson(url + group.join(','));
      for (const n of group) await save(n, d?.[n]?.downloads ?? 0);
    } catch {
      for (const n of group) out.set(n, null);
    }
  });
  const slow = missing.filter((n) => n[0] === '@');
  for (const [i, n] of slow.entries()) {
    onProgress(i + 1, slow.length);
    try {
      await save(n, (await getJson(url + n, { retries: 2 }))?.downloads ?? 0);
    } catch {
      out.set(n, null);
    }
    await sleep(1050);
  }
  return out;
}

function dependents(node) {
  return cached(`dependents:${node.id}`, async () => {
    const d = await getJson(`https://api.deps.dev/v3alpha/systems/npm/packages/${encodeURIComponent(node.name)}/versions/${encodeURIComponent(node.version)}:dependents`);
    return d?.dependentCount ?? null;
  }, WEEK).catch(() => null);
}

const pypiTop = () => cached('pypi-top', async () => {
  const doc = await getJson('https://hugovk.github.io/top-pypi-packages/top-pypi-packages.min.json');
  return Object.fromEntries(doc.rows.map((r, i) => [pypiName(r.project), [i + 1, r.download_count]]));
}, WEEK).catch(() => null);

async function projects(keys) {
  const out = new Map();
  const missing = [];
  for (const k of keys) {
    const hit = await cacheGet(`proj:${k}`, WEEK);
    if (hit !== undefined) out.set(k, hit);
    else missing.push(k);
  }
  await pool(chunk(missing, 100), 3, async (group) => {
    try {
      const got = new Map();
      let pageToken;
      do {
        const res = await getJson('https://api.deps.dev/v3alpha/projectbatch', { method: 'POST', body: { requests: group.map((id) => ({ projectKey: { id } })), pageToken } });
        for (const r of res?.responses || []) {
          const p = r.project;
          got.set(r.request.projectKey.id, p ? {
            stars: p.starsCount ?? 0,
            forks: p.forksCount ?? 0,
            scorecard: p.scorecard?.overallScore ?? null,
            maintained: p.scorecard?.checks?.find((c) => c.name === 'Maintained')?.score ?? null,
            scorecardDate: p.scorecard?.date ?? null,
          } : null);
        }
        pageToken = res?.nextPageToken;
      } while (pageToken);
      for (const k of group) {
        const v = got.get(k) ?? null;
        out.set(k, v);
        await cacheSet(`proj:${k}`, v);
      }
    } catch {
      for (const k of group) out.set(k, undefined);
    }
  });
  return out;
}

const OSV_ECO = { npm: 'npm', pypi: 'PyPI' };
const SEV = { CRITICAL: 'critical', HIGH: 'high', MODERATE: 'medium', MEDIUM: 'medium', LOW: 'low' };

async function vulnerabilities(nodes) {
  const out = new Map();
  const missing = [];
  for (const n of nodes) {
    const hit = await cacheGet(`osv:${n.id}`);
    if (hit !== undefined) out.set(n.id, hit);
    else missing.push(n);
  }
  let failed = false;
  await pool(chunk(missing, 400), 2, async (group) => {
    try {
      const res = await getJson('https://api.osv.dev/v1/querybatch', { method: 'POST', body: { queries: group.map((n) => ({ package: { name: n.name, ecosystem: OSV_ECO[n.eco] }, version: n.version })) } });
      for (const [i, n] of group.entries()) {
        const ids = (res.results[i]?.vulns || []).map((v) => v.id);
        out.set(n.id, ids);
        await cacheSet(`osv:${n.id}`, ids);
      }
    } catch {
      failed = true;
    }
  });
  const details = new Map();
  await pool(new Set([...out.values()].flat()), 10, async (id) => {
    const d = await cached(`vuln:${id}`, async () => {
      const v = await getJson(`https://api.osv.dev/v1/vulns/${id}`);
      if (!v) return null;
      return { id, aliases: v.aliases || [], summary: v.summary || (v.details || '').split('\n')[0].slice(0, 160), severity: SEV[String(v.database_specific?.severity || '').toUpperCase()] || null, withdrawn: !!v.withdrawn, malware: id.startsWith('MAL-') }; 
    }, WEEK).catch(() => ({ id, aliases: [], summary: '', severity: null }));
    if (d && !d.withdrawn) details.set(id, d);
  });
  const result = new Map();
  for (const [nodeId, ids] of out) {
    const seen = new Set();
    const list = [];
    // GHSA entries carry a severity; sort them first so PYSEC/CVE duplicates collapse into them.
    for (const d of ids.map((id) => details.get(id)).filter(Boolean).sort((a, b) => Number(!!b.severity) - Number(!!a.severity))) {
      if (seen.has(d.id) || d.aliases.some((a) => seen.has(a))) continue;
      seen.add(d.id);
      d.aliases.forEach((a) => seen.add(a));
      list.push(d);
    }
    result.set(nodeId, list);
  }
  return { result, failed };
}

export async function collect(nodes, cfg, onProgress = () => {}) {
  const pub = nodes.filter((n) => n.source === 'registry' && n.version !== 'unknown');
  const meta = new Map(nodes.map((n) => [n.id, { errors: [] }]));
  let done = 0;
  const registry = pool(pub, 12, async (n) => {
    try {
      meta.get(n.id).registry = await (n.eco === 'npm' ? npmRegistry : pypiRegistry)(n.name, n.version);
    } catch (err) {
      meta.get(n.id).errors.push(`registry: ${err.message}`);
    }
    onProgress(++done, pub.length);
  });
  const scoped = pub.filter((n) => n.eco === 'npm' && n.name[0] === '@');
  const usedBy = pool(scoped, 12, async (n) => {
    meta.get(n.id).dependents = await dependents(n);
  });
  const [, , downloads, top, vulns] = await Promise.all([
    registry,
    usedBy,
    npmDownloads([...new Set(pub.filter((n) => n.eco === 'npm' && n.name[0] !== '@').map((n) => n.name))]),
    pub.some((n) => n.eco === 'pypi') ? pypiTop() : null,
    vulnerabilities(pub),
  ]);
  // Per-package download lookups are slow, so ask for one member of each scope first: an established
  // member vouches for the rest of its scope, and only the remaining scopes are looked up in full.
  const scopeOf = (n) => n.name.split('/')[0];
  const used = (n) => meta.get(n.id).dependents ?? 0;
  const bigScopes = new Set(scoped.filter((n) => used(n) >= cfg.establishedDependents).map(scopeOf));
  const rest = scoped.filter((n) => !bigScopes.has(scopeOf(n))).sort((a, b) => used(b) - used(a));
  const leaders = [...new Map(rest.toReversed().map((n) => [scopeOf(n), n.name])).values()];
  const note = (label) => (d, t) => onProgress(d, t, label);
  for (const [k, v] of await npmDownloads([], leaders, note('download stats, one per scope'))) downloads.set(k, v);
  const weak = new Set(leaders.filter((name) => !((downloads.get(name) ?? 0) >= cfg.establishedWeeklyDownloads)).map((name) => name.split('/')[0]));
  const members = [...new Set(rest.filter((n) => weak.has(scopeOf(n)) && used(n) < cfg.minDependents).map((n) => n.name))];
  for (const [k, v] of await npmDownloads([], members, note('download stats, little-known scopes'))) downloads.set(k, v);
  const repos = await projects([...new Set(pub.map((n) => meta.get(n.id).registry?.repo).filter(Boolean))]);
  for (const n of pub) {
    const m = meta.get(n.id);
    if (n.eco === 'npm') m.weeklyDownloads = downloads.get(n.name) ?? null;
    else if (top) {
      m.pypiRank = top[n.name]?.[0] ?? null;
      m.monthlyDownloads = top[n.name]?.[1] ?? null;
      m.pypiTopSize = Object.keys(top).length;
    }
    m.project = m.registry?.repo ? repos.get(m.registry.repo) : null;
    m.vulns = vulns.result.get(n.id) || [];
    if (vulns.failed && !vulns.result.has(n.id)) m.errors.push('vulnerability lookup failed');
  }
  return meta;
}
