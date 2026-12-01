import test from 'node:test';
import assert from 'node:assert/strict';
import { fromPackageLock, fromPnpmLock, fromYarnLock } from '../src/resolve/npm.js';
import { fromUvLock, fromPoetryLock, parseRequirement } from '../src/resolve/python.js';
import { evaluate, verdictOf, DEFAULTS } from '../src/rules.js';
import { repoKey } from '../src/collect.js';

const ids = (g) => [...g.nodes.keys()].sort();

test('package-lock: nested versions, dev roots, git source', () => {
  const g = fromPackageLock({
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { a: '^1' }, devDependencies: { d: '^1' } },
      'node_modules/a': { version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz', dependencies: { b: '^2' } },
      'node_modules/a/node_modules/b': { version: '2.0.0', hasInstallScript: true },
      'node_modules/b': { version: '1.0.0' },
      'node_modules/d': { version: '1.0.0', dev: true, resolved: 'git+ssh://git@github.com/x/d.git#abc', dependencies: { b: '^1' } },
    },
  }).analyze();
  assert.deepEqual(ids(g), ['npm:a@1.0.0', 'npm:b@1.0.0', 'npm:b@2.0.0', 'npm:d@1.0.0']);
  assert.deepEqual(g.nodes.get('npm:b@2.0.0').path, ['npm:a@1.0.0', 'npm:b@2.0.0']);
  assert.equal(g.nodes.get('npm:b@2.0.0').prod, true);
  assert.equal(g.nodes.get('npm:b@1.0.0').prod, false);
  assert.equal(g.nodes.get('npm:d@1.0.0').source, 'git');
});

test('pnpm-lock v9: peers suffix, aliases, importers', () => {
  const g = fromPnpmLock(`lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      a:
        specifier: ^1
        version: 1.0.0(peer@3.0.0)
    devDependencies:
      '@s/d':
        specifier: ^1
        version: 1.0.0
packages:
  a@1.0.0:
    resolution: {integrity: sha512-x}
  '@s/d@1.0.0':
    resolution: {integrity: sha512-x}
  peer@3.0.0:
    resolution: {integrity: sha512-x}
snapshots:
  a@1.0.0(peer@3.0.0):
    dependencies:
      peer: 3.0.0
      alias: '@s/d@1.0.0'
  '@s/d@1.0.0': {}
  peer@3.0.0: {}
`).analyze();
  assert.deepEqual(ids(g), ['npm:@s/d@1.0.0', 'npm:a@1.0.0', 'npm:peer@3.0.0']);
  assert.deepEqual([...g.nodes.get('npm:a@1.0.0').deps].sort(), ['npm:@s/d@1.0.0', 'npm:peer@3.0.0']);
  assert.equal(g.roots.get('npm:@s/d@1.0.0'), 'dev');
});

test('yarn.lock v1 and berry', () => {
  const v1 = fromYarnLock(`# yarn lockfile v1

"@s/a@^1.0.0", "@s/a@^1.1.0":
  version "1.2.0"
  resolved "https://registry.yarnpkg.com/@s/a/-/a-1.2.0.tgz#abc"
  dependencies:
    b "~2.0.0"

b@~2.0.0:
  version "2.0.3"
  resolved "https://registry.yarnpkg.com/b/-/b-2.0.3.tgz#abc"
`, { dependencies: { '@s/a': '^1.0.0' } }).analyze();
  assert.deepEqual(ids(v1), ['npm:@s/a@1.2.0', 'npm:b@2.0.3']);
  assert.deepEqual(v1.nodes.get('npm:b@2.0.3').path, ['npm:@s/a@1.2.0', 'npm:b@2.0.3']);

  const berry = fromYarnLock(`__metadata:
  version: 8

"a@npm:^1.0.0":
  version: 1.2.0
  resolution: "a@npm:1.2.0"
  dependencies:
    b: "npm:~2.0.0"
  checksum: abc
  languageName: node
  linkType: hard

"b@npm:~2.0.0":
  version: 2.0.3
  resolution: "b@npm:2.0.3"
  languageName: node
  linkType: hard

"root@workspace:.":
  version: 0.0.0-use.local
  resolution: "root@workspace:."
  dependencies:
    a: "npm:^1.0.0"
  languageName: unknown
  linkType: soft
`, {}).analyze();
  assert.deepEqual(ids(berry), ['npm:a@1.2.0', 'npm:b@2.0.3']);
  assert.ok(berry.roots.has('npm:a@1.2.0'));
  assert.ok(berry.nodes.get('npm:a@1.2.0').deps.has('npm:b@2.0.3'));
});

test('uv.lock and poetry.lock', () => {
  const uv = fromUvLock(`version = 1

[[package]]
name = "app"
version = "0.1.0"
source = { virtual = "." }
dependencies = [
    { name = "requests" },
]

[package.dev-dependencies]
dev = [
    { name = "pytest" },
]

[[package]]
name = "requests"
version = "2.31.0"
source = { registry = "https://pypi.org/simple" }
dependencies = [
    { name = "idna" },
]

[[package]]
name = "idna"
version = "3.7"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "pytest"
version = "8.0.0"
source = { git = "https://github.com/pytest-dev/pytest" }
`).analyze();
  assert.deepEqual(ids(uv), ['pypi:idna@3.7', 'pypi:pytest@8.0.0', 'pypi:requests@2.31.0']);
  assert.equal(uv.roots.get('pypi:pytest@8.0.0'), 'dev');
  assert.equal(uv.nodes.get('pypi:pytest@8.0.0').source, 'git');
  assert.deepEqual(uv.nodes.get('pypi:idna@3.7').path, ['pypi:requests@2.31.0', 'pypi:idna@3.7']);

  const poetry = fromPoetryLock(`[[package]]
name = "Flask"
version = "3.0.0"

[package.dependencies]
Werkzeug = ">=3.0.0"

[[package]]
name = "werkzeug"
version = "3.0.1"
`, '[tool.poetry.dependencies]\npython = "^3.11"\nflask = "^3.0"\n').analyze();
  assert.deepEqual([...poetry.roots.keys()], ['pypi:flask@3.0.0']);
  assert.ok(poetry.nodes.get('pypi:flask@3.0.0').deps.has('pypi:werkzeug@3.0.1'));
});

test('requirement lines', () => {
  assert.deepEqual(parseRequirement('Django==4.2.1 ; python_version > "3.8"  # web'), { name: 'Django', pinned: '4.2.1', constraint: '==4.2.1' });
  assert.equal(parseRequirement('requests[socks]>=2.0').pinned, undefined);
  assert.equal(parseRequirement('-r base.txt').include, 'base.txt');
  assert.equal(parseRequirement('git+https://github.com/a/b.git@main#egg=b').name, 'b');
  assert.equal(parseRequirement('--index-url https://x'), null);
});

test('repo urls', () => {
  assert.equal(repoKey('git+https://github.com/Expressjs/Express.git'), 'github.com/expressjs/express');
  assert.equal(repoKey({ url: 'git@github.com:a/b.git' }), 'github.com/a/b');
  assert.equal(repoKey('github:a/b'), 'github.com/a/b');
  assert.equal(repoKey('https://github.com/a/b/tree/main/packages/c'), 'github.com/a/b');
  assert.equal(repoKey('https://example.com/x'), null);
});

test('rules', () => {
  const now = Date.parse('2026-11-30');
  const node = { eco: 'npm', name: 'x', version: '1.0.0', source: 'registry' };
  const reg = { created: '2015-01-01', lastPublish: '2026-06-01', versionPublished: '2026-06-01', maintainers: ['a', 'b'], installScripts: [], repo: 'github.com/a/x', latest: '1.0.0' };
  const run = (n, m) => evaluate(n, { errors: [], vulns: [], ...m }, DEFAULTS, now);
  assert.equal(verdictOf(run(node, { registry: reg, weeklyDownloads: 5e6 })), 'ok');
  assert.equal(run(node, { registry: reg, weeklyDownloads: 12 })[0].rule, 'unknown-publisher');
  assert.equal(verdictOf(run(node, { registry: reg, weeklyDownloads: 12, vouchedBy: 'same npm scope as y' })), 'ok');
  // stars from an unattested repository link must not buy trust
  assert.equal(verdictOf(run(node, { registry: reg, weeklyDownloads: 12, project: { stars: 90000 } })), 'block');
  assert.equal(verdictOf(run(node, { registry: { ...reg, lastPublish: '2021-01-01' }, weeklyDownloads: 5e6 })), 'block');
  assert.equal(verdictOf(run(node, { registry: { ...reg, lastPublish: '2024-01-01' }, weeklyDownloads: 5e6 })), 'review');
  assert.equal(verdictOf(run(node, { registry: { ...reg, created: '2026-11-01' }, weeklyDownloads: 5000 })), 'block');
  assert.equal(verdictOf(run(node, { registry: { ...reg, versionPublished: '2026-11-28' }, weeklyDownloads: 5e6 })), 'review');
  assert.equal(verdictOf(run(node, { registry: { ...reg, installScripts: ['postinstall'] }, weeklyDownloads: 5000 })), 'review');
  assert.equal(run(node, { registry: reg, weeklyDownloads: 5e6, vulns: [{ id: 'MAL-1', malware: true, summary: 'bad' }] })[0].severity, 'critical');
  assert.equal(run(node, { registry: { notFound: true } })[0].rule, 'not-found');
  assert.equal(verdictOf(run({ ...node, source: 'git', resolved: 'git+https://x' }, {})), 'block');
});
