const on = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (on ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const red = c(31), yellow = c(33), green = c(32), dim = c(2), bold = c(1), cyan = c(36);
const SEV = { critical: (s) => bold(red(s)), high: red, medium: yellow, low: dim };
const short = (id) => id.replace(/^(npm|pypi):/, '');

function pkgBlock(p, lines) {
  const mark = p.verdict === 'block' ? red('✖') : yellow('!');
  lines.push(`${mark} ${bold(short(p.id))} ${dim(`[${p.eco}${p.prod ? '' : ', dev'}]`)}`);
  if (p.path.length > 1) lines.push(`    ${dim('via ' + p.path.map(short).join(' → '))}`);
  for (const f of p.findings.filter((f) => f.severity !== 'low')) {
    lines.push(`    ${SEV[f.severity](f.severity.toUpperCase().padEnd(8))} ${f.title}`);
    if (f.detail) lines.push(`             ${dim(f.detail.length > 220 ? f.detail.slice(0, 217) + '…' : f.detail)}`);
  }
}

export function renderTerminal(report, { verbose = false } = {}) {
  const lines = [];
  for (const pr of report.projects) {
    lines.push('', bold(cyan(pr.label)) + dim(`  (${pr.type})`));
    if (pr.error) {
      lines.push(red(`  could not be scanned: ${pr.error}`));
      continue;
    }
    if (pr.note) lines.push(yellow(`  note: ${pr.note}`));
    const s = pr.summary;
    lines.push(`  ${s.total} packages in the tree, ${pr.roots.length} direct · ${red(s.block + ' block')} · ${yellow(s.review + ' review')} · ${green(s.ok + ' ok')}`, '');
    const blocked = pr.packages.filter((p) => p.verdict === 'block');
    const review = pr.packages.filter((p) => p.verdict === 'review');
    if (blocked.length) lines.push(bold(red(`BLOCK — must not stay (${blocked.length})`)));
    for (const p of blocked) pkgBlock(p, lines);
    if (review.length) {
      lines.push('', bold(yellow(`REVIEW (${review.length})`)));
      if (verbose) for (const p of review) pkgBlock(p, lines);
      else {
        for (const p of review.slice(0, 15)) lines.push(`${yellow('!')} ${short(p.id).padEnd(38)} ${dim(p.findings.filter((f) => f.severity === 'medium').map((f) => f.title).join('; '))}`);
        if (review.length > 15) lines.push(dim(`  … and ${review.length - 15} more (use --verbose or the HTML report)`));
      }
    }
    const bad = pr.roots.filter((r) => r.block || r.review);
    if (bad.length) {
      lines.push('', bold('What each direct dependency drags in'));
      for (const r of bad.slice(0, verbose ? Infinity : 25)) {
        lines.push(`  ${short(r.id).padEnd(40)} ${dim(String(r.total).padStart(4) + ' pkgs')}  ${r.block ? red(String(r.block).padStart(3) + ' block') : dim('  0 block')}  ${r.review ? yellow(String(r.review).padStart(3) + ' review') : dim('  0 review')}${r.kind === 'dev' ? dim('  dev') : ''}`);
      }
      if (!verbose && bad.length > 25) lines.push(dim(`  … and ${bad.length - 25} more`));
    }
  }
  const t = report.projects.reduce((a, p) => ({ block: a.block + (p.summary?.block || 0), review: a.review + (p.summary?.review || 0) }), { block: 0, review: 0 });
  lines.push('', t.block ? bold(red(`✖ ${t.block} package(s) fail the trust policy`)) : t.review ? bold(yellow(`! nothing blocked, ${t.review} package(s) need a look`)) : bold(green('✔ every package in the tree passes')), '');
  return lines.join('\n');
}
