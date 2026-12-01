#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { settings } from './http.js';
import { DEFAULTS } from './rules.js';
import { discover, resolveManifest, resolveSpec, audit } from './scan.js';
import { renderTerminal } from './report/terminal.js';
import { renderHtml } from './report/html.js';

const HELP = `depsentry — walks the whole dependency tree and flags packages you have no reason to trust

Usage
  depsentry scan [path]            audit every npm / Python manifest under path (default: .)
  depsentry check <pkg> [pkg...]   audit a package and its full tree BEFORE installing it
                                   express, express@4.18.2, pypi:requests, pypi:requests==2.31.0

Options
  --prod               ignore dev-only dependencies
  --html <file>        write a self-contained HTML report
  --json <file>        write the full result as JSON
  --fail-on <level>    exit 1 on: block (default), review, never
  --config <file>      thresholds and allow-list (default: .depsentry.json in the scanned path)
  --depth <n>          how deep to look for manifests (default 4)
  --no-cache           ignore cached registry answers (~/.cache/depsentry, 24 h)
  --verbose            print every finding in the terminal
`;

function parseArgs(argv) {
  const o = { _: [] };
  const valued = new Set(['html', 'json', 'fail-on', 'config', 'depth']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) o._.push(a);
    else if (a.includes('=')) o[a.slice(2, a.indexOf('='))] = a.slice(a.indexOf('=') + 1);
    else if (valued.has(a.slice(2))) o[a.slice(2)] = argv[++i];
    else o[a.slice(2)] = true;
  }
  return o;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [cmd, ...rest] = args._;
  if (!cmd || args.help || !['scan', 'check'].includes(cmd)) {
    process.stdout.write(HELP);
    return cmd || args.help ? (args.help ? 0 : 2) : 0;
  }
  if (args['no-cache']) settings.cache = false;
  const tty = process.stderr.isTTY;
  const status = (s) => tty && process.stderr.write(`\r\x1b[K${s}`);

  const targets = [];
  let base = process.cwd();
  if (cmd === 'scan') {
    base = path.resolve(rest[0] || '.');
    const manifests = await discover(base, Number(args.depth ?? 4));
    if (!manifests.length) {
      console.error(`No npm or Python manifests found under ${base}`);
      return 2;
    }
    for (const m of manifests) {
      const label = path.relative(base, m.file) || path.basename(m.file);
      status(`resolving ${label}`);
      try {
        const graph = await resolveManifest(m);
        if (graph.nodes.size) targets.push({ label, type: m.type, graph });
      } catch (err) {
        targets.push({ label, type: m.type, graph: new (await import('./graph.js')).Graph(), error: err.message });
      }
    }
  } else {
    if (!rest.length) {
      console.error('check needs at least one package, e.g. depsentry check express');
      return 2;
    }
    for (const spec of rest) {
      status(`resolving ${spec}`);
      const graph = await resolveSpec(spec);
      targets.push({ label: [...graph.roots.keys()][0].replace(/^(npm|pypi):/, ''), type: 'not installed yet', graph });
    }
  }

  const cfgFile = args.config || path.join(base, '.depsentry.json');
  const user = await readFile(cfgFile, 'utf8').then(JSON.parse, (err) => {
    if (args.config) throw new Error(`cannot read config ${cfgFile}: ${err.message}`);
    return {};
  });
  const cfg = { ...DEFAULTS, ...user };

  const report = await audit(targets, cfg, { prodOnly: !!args.prod, onProgress: (d, t, label = 'checking packages') => status(`${label} ${d}/${t}`) });
  for (const [i, t] of targets.entries()) if (t.error) report.projects[i].error = t.error;
  status('');
  process.stdout.write(renderTerminal(report, { verbose: !!args.verbose }));
  if (args.json) await writeFile(args.json, JSON.stringify(report, null, 2));
  if (args.html) {
    await writeFile(args.html, renderHtml(report));
    console.log(`HTML report: ${path.resolve(args.html)}`);
  }
  const failOn = args['fail-on'] || 'block';
  const sum = (k) => report.projects.reduce((a, p) => a + (p.summary?.[k] || 0), 0);
  if (failOn === 'never') return 0;
  return sum('block') || (failOn === 'review' && sum('review')) ? 1 : 0;
}

main().then((code) => process.exit(code), (err) => {
  console.error(`\ndepsentry: ${err.message}`);
  process.exit(2);
});
