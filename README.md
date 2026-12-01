# depsentry

Walks the whole dependency tree of a project — direct dependencies and everything they pull in — and
flags every package there is no reason to trust: unknown publishers, abandoned packages, known malware,
vulnerable or deprecated releases, things that run code at install time.

No dependencies of its own. Node 20+.

## Use

```sh
node src/cli.js scan ~/code/my-project            # every manifest under the folder
node src/cli.js scan . --prod --html report.html  # production tree only, plus an HTML report
node src/cli.js check express pypi:requests       # audit a package and its tree BEFORE installing
```

Exit code is 1 when anything is blocked, so it can gate CI (`--fail-on review` is stricter, `--fail-on never` only reports).

## What it reads

| Ecosystem | Files |
|---|---|
| npm | `package-lock.json` / `npm-shrinkwrap.json` (v2, v3), `pnpm-lock.yaml` (v6+), `yarn.lock` (classic and berry), bare `package.json` (resolved with `npm install --package-lock-only --ignore-scripts`) |
| Python | `uv.lock`, `poetry.lock`, `Pipfile.lock`, `requirements*.txt`, `pyproject.toml` |

Lockfiles give the exact tree. Flat Python lists (`requirements.txt`, `Pipfile.lock`, `pyproject.toml`) carry no
edges, so the tree is taken from deps.dev's resolution of each listed package; anything deps.dev cannot
resolve is reported rather than skipped.

## What gets a package blocked

| Rule | Verdict |
|---|---|
| Listed in OSV as malicious (`MAL-…`) | block |
| Not in the public registry, or the release was unpublished | block |
| Known vulnerability, high or critical | block (medium → review) |
| Deprecated, yanked, or marked inactive by its author | block |
| Unknown publisher: under 1,000 downloads a week (npm) or outside the top PyPI packages | block |
| No release in 4+ years | block (2+ years → review) |
| First published less than 90 days ago | block (review if already widely used) |
| Installed from git, a URL, or a local path | block |
| Runs install scripts | block for unknown publishers, review for little-known ones |
| Release is under 7 days old, version not pinned, publisher is not a current maintainer, no source repository | review |

A little-known package is still treated as coming from a known publisher when it sits in the same npm scope
as an established package in the tree, or shares both a maintainer account and a repository with one.
Repository stars only count when the release carries a provenance attestation, because the repository link
in package metadata is self-declared.

Every flagged package is shown with the chain that brings it in (`your-dep → a → b`) and each direct
dependency gets a tally of what it drags along.

## Tuning

Put `.depsentry.json` in the scanned folder (or pass `--config`):

```json
{
  "staleYears": 2,
  "abandonedYears": 4,
  "newPackageDays": 90,
  "freshVersionDays": 7,
  "minWeeklyDownloads": 1000,
  "allow": {
    "npm:inherits": "frozen on purpose, 30 lines, reviewed 2026-11",
    "pypi:some-internal-fork@1.2.0": "our own fork"
  }
}
```

## Where the data comes from

npm and PyPI registries (publish dates, maintainers, deprecation, install scripts), api.npmjs.org (downloads),
deps.dev (dependency trees, repository stats, OpenSSF Scorecard, dependents), osv.dev (vulnerabilities and
malware), and the top-pypi-packages list. Only package names and versions are sent. Packages resolved from a
private registry, git or a path are never looked up publicly. Answers are cached in `~/.cache/depsentry` for a day.

## Limits

- It judges reputation and maintenance signals; it does not read package source code.
- Download counts for scoped npm packages are rate-limited to about one a second, so the first scan of a
  large tree can take a minute or two. Later scans are served from cache.
- yarn berry parsing is covered by a synthetic test only.
