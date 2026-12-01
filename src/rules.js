export const DEFAULTS = {
  staleYears: 2,
  abandonedYears: 4,
  newPackageDays: 90,
  freshVersionDays: 7,
  minWeeklyDownloads: 1000,
  establishedWeeklyDownloads: 100000,
  minStars: 100,
  minDependents: 100,
  establishedDependents: 5000,
  establishedStars: 1000,
  establishedPypiRank: 5000,
  allow: {},
};

export const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const DAY = 24 * 3600e3;
const YEAR = 365.25 * DAY;
const n = (x) => (x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : x >= 1e3 ? Math.round(x / 1e3) + 'k' : String(x));
const ago = (ms) => (ms >= YEAR ? `${(ms / YEAR).toFixed(1)} years` : `${Math.max(0, Math.round(ms / DAY))} days`);

// How much evidence there is that real people use and watch this package.
export function reputation(node, meta, cfg) {
  const base = ownReputation(node, meta, cfg);
  return meta.vouchedBy && (base === 'unknown' || base === 'unverified') ? 'known' : base;
}

// A repository link is self-declared, so its stars only count when the release carries a provenance attestation.
export function ownReputation(node, meta, cfg) {
  const stars = meta.registry?.provenance ? meta.project?.stars ?? 0 : 0;
  if (node.eco === 'npm') {
    const dl = meta.weeklyDownloads;
    const used = meta.dependents;
    if ((dl ?? 0) >= cfg.establishedWeeklyDownloads || (used ?? 0) >= cfg.establishedDependents || stars >= cfg.establishedStars) return 'established';
    if ((dl ?? 0) >= cfg.minWeeklyDownloads || (used ?? 0) >= cfg.minDependents || stars >= cfg.minStars) return 'known';
    return dl == null ? 'unverified' : 'unknown';
  }
  if (meta.pypiTopSize == null) return 'unverified';
  if (meta.pypiRank && meta.pypiRank <= cfg.establishedPypiRank) return 'established';
  return meta.pypiRank ? 'known' : 'unknown';
}

export function evaluate(node, meta, cfg = DEFAULTS, now = Date.now()) {
  const out = [];
  const add = (rule, severity, title, detail = '') => out.push({ rule, severity, title, detail });

  if (node.source !== 'registry') {
    const what = { git: 'a git repository', url: 'a direct URL', file: 'a local path', 'custom-registry': 'a non-default registry' }[node.source];
    add('non-registry-source', node.source === 'git' || node.source === 'url' ? 'high' : 'medium', `Installed from ${what}`, `${node.resolved || ''} — nothing here can be checked against the public registry, and a git or URL source can change under you.`.trim());
    return out;
  }
  if (node.unpinned) add('unpinned', 'medium', 'Version is not pinned', `Requirement is "${node.unpinned}", so every install may pull a different release, including one published minutes ago. Checked against ${node.version}.`);
  if (node.treeUnknown) add('tree-unknown', 'medium', 'Its own dependencies could not be resolved', 'deps.dev has no resolved tree for this package, so whatever it pulls in was not checked. Use a lockfile to get full coverage.');
  if (node.version === 'unknown') {
    add('not-found', 'critical', 'Not found in the public registry', 'The name does not resolve. If this is an internal package, an attacker can claim the public name (dependency confusion).');
    return out;
  }

  const r = meta.registry;
  for (const v of meta.vulns || []) {
    const ref = `${v.id} · https://osv.dev/vulnerability/${v.id}`;
    if (v.malware) add('malware', 'critical', `Known malicious package: ${v.summary || v.id}`, ref);
    else add('vulnerability', v.severity || 'medium', v.summary || v.id, v.severity ? ref : `${ref} · severity not rated`);
  }
  if (!r) {
    add('no-data', 'medium', 'Registry metadata could not be fetched', meta.errors.join('; '));
    return out;
  }
  if (r.notFound) {
    add('not-found', 'critical', r.unpublished ? 'Package was unpublished from the registry' : 'Not found in the public registry', 'The name is free to be claimed by anyone, or the package was pulled. Either way it cannot stay.');
    return out;
  }

  const rep = reputation(node, meta, cfg);
  const age = r.created ? now - Date.parse(r.created) : null;
  const sinceLast = r.lastPublish ? now - Date.parse(r.lastPublish) : null;
  const sinceVersion = r.versionPublished ? now - Date.parse(r.versionPublished) : null;
  const scripts = [...new Set([...(r.installScripts || []), ...(node.hasInstallScript && !r.installScripts?.length ? ['install'] : [])])];

  if (r.versionMissing) add('version-missing', 'high', 'This version is no longer in the registry', 'The release was unpublished. Whatever replaces it will not be the code that was originally resolved.');
  if (r.deprecated) add('deprecated', 'high', 'Deprecated by its maintainers', r.deprecated);
  else if (r.latestDeprecated) add('deprecated', 'high', 'The whole package is deprecated', r.latestDeprecated);
  if (r.yanked) add('yanked', 'high', 'This release was yanked', r.yanked);
  if (r.inactive) add('inactive', 'high', 'Marked inactive by its author', 'PyPI classifier "Development Status :: 7 - Inactive".');

  if (rep === 'unknown') {
    const facts = [];
    if (node.eco === 'npm') facts.push(meta.weeklyDownloads != null ? `${n(meta.weeklyDownloads)} downloads/week` : `${n(meta.dependents)} packages depend on it`);
    else facts.push(`outside the top ${n(meta.pypiTopSize)} PyPI packages`);
    facts.push(r.repo ? `${n(meta.project?.stars ?? 0)} stars on ${r.repo}` : 'no source repository linked');
    if (r.maintainers?.length) facts.push(r.maintainers.length === 1 ? `one maintainer (${r.maintainers[0]})` : `${r.maintainers.length} maintainers`);
    if (age != null) facts.push(`first published ${ago(age)} ago`);
    add('unknown-publisher', 'high', 'Unknown publisher, almost nobody uses this', facts.join(' · '));
  } else if (rep === 'unverified') {
    add('unverified', 'medium', 'Popularity could not be verified', 'Download statistics were unavailable for this package.');
  } else if (rep === 'known') {
    if (!r.repo) add('no-source', 'medium', 'No source repository linked', 'The published code cannot be compared with any public source.');
    if (r.maintainers?.length === 1) add('single-maintainer', 'low', `Single maintainer (${r.maintainers[0]})`, 'One account controls every release.');
  } else if (!r.repo) {
    add('no-source', 'low', 'No source repository linked');
  }

  if (age != null && age < cfg.newPackageDays * DAY) add('new-package', rep === 'established' ? 'medium' : 'high', `Package is only ${ago(age)} old`, `First published ${r.created.slice(0, 10)}. Too new to have any track record.`);
  if (sinceVersion != null && sinceVersion < cfg.freshVersionDays * DAY) add('fresh-version', 'medium', `This version was published ${ago(sinceVersion)} ago`, `Malicious releases are usually caught within days; wait at least ${cfg.freshVersionDays} days before adopting a release.`);

  if (sinceLast != null) {
    const unmaintained = meta.project?.maintained === 0 ? ' The repository shows no recent activity either.' : '';
    if (sinceLast > cfg.abandonedYears * YEAR) add('abandoned', 'high', `No release in ${ago(sinceLast)}`, `Last release ${r.lastPublish.slice(0, 10)}. Nobody is shipping fixes for this package.${unmaintained}`);
    else if (sinceLast > cfg.staleYears * YEAR) add('stale', 'medium', `No release in ${ago(sinceLast)}`, `Last release ${r.lastPublish.slice(0, 10)}.${unmaintained}`);
    else if (meta.project?.maintained === 0 && sinceLast > YEAR) add('inactive-repo', 'low', 'Repository shows no recent activity', `OpenSSF Scorecard "Maintained" check is 0; last release ${r.lastPublish.slice(0, 10)}.`);
  }

  if (scripts.length) add('install-script', { unknown: 'high', unverified: 'high', known: 'medium', established: 'low' }[rep], 'Runs code at install time', `Lifecycle scripts: ${scripts.join(', ')}. They execute on every machine that installs this tree.`);
  if (r.publisher && !/github actions|gitlab|oidc|bot$/i.test(r.publisher) && r.priorPublishers?.length >= 1 && !r.priorPublishers.includes(r.publisher) && !(r.maintainers || []).includes(r.publisher)) {
    add('publisher-changed', rep === 'established' ? 'low' : 'medium', `Published by an account that is not a current maintainer (${r.publisher})`, `Earlier releases came from ${r.priorPublishers.join(', ')}.`);
  }
  if (r.latest && r.latest !== node.version && sinceVersion != null && sinceVersion > cfg.staleYears * YEAR && !(sinceLast > cfg.staleYears * YEAR)) {
    add('outdated', 'low', `Installed release is ${ago(sinceVersion)} old`, `Latest is ${r.latest}.`);
  }
  if (meta.project?.scorecard != null && meta.project.scorecard < 3) add('low-scorecard', 'low', `OpenSSF Scorecard ${meta.project.scorecard}/10`, 'The repository follows few security practices.');
  return out;
}

export function verdictOf(findings) {
  if (findings.some((f) => f.severity === 'critical' || f.severity === 'high')) return 'block';
  if (findings.some((f) => f.severity === 'medium')) return 'review';
  return 'ok';
}
