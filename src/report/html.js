const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>depsentry report</title>
<style>
:root{--bg:#f6f4ef;--ink:#1b1a17;--mute:#6d6a62;--line:#dcd8cd;--panel:#fffdf8;--block:#b3261e;--review:#9a6700;--ok:#2d6a3e;--accent:#1b1a17}
@media (prefers-color-scheme:dark){:root{--bg:#141412;--ink:#ecebe6;--mute:#9a978d;--line:#34332f;--panel:#1c1c19;--block:#ff8a7e;--review:#e2b34a;--ok:#7fc492;--accent:#ecebe6}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:1080px;margin:0 auto;padding:48px 24px 96px}
h1{font:600 15px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.02em;margin:0 0 40px;color:var(--mute)}
.head{display:flex;flex-wrap:wrap;gap:16px 56px;align-items:flex-end;padding-bottom:32px;border-bottom:1px solid var(--line)}
.big{font:700 clamp(56px,12vw,104px)/.9 ui-sans-serif,system-ui,sans-serif;letter-spacing:-.04em}
.big.block{color:var(--block)}.big.review{color:var(--review)}.big.ok{color:var(--ok)}
.lede{max-width:44ch;font-size:17px;margin:0 0 6px}
.meta{color:var(--mute);font-size:13px;margin:0}
section{margin-top:56px}
h2{font:600 22px/1.2 ui-sans-serif,system-ui,sans-serif;margin:0 0 4px;word-break:break-all}
.sub{color:var(--mute);margin:0 0 20px;font-size:14px}
.tally{display:flex;flex-wrap:wrap;gap:8px 28px;margin:0 0 24px;font-variant-numeric:tabular-nums}
.tally b{font-size:22px;margin-right:6px}
.t-block b{color:var(--block)}.t-review b{color:var(--review)}.t-ok b{color:var(--ok)}
.bar{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px;align-items:center}
.bar button{font:inherit;font-size:13px;padding:6px 12px;border:1px solid var(--line);background:transparent;color:var(--ink);border-radius:999px;cursor:pointer}
.bar button[aria-pressed=true]{background:var(--accent);color:var(--bg);border-color:var(--accent)}
.bar input{font:inherit;font-size:13px;padding:6px 12px;border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:999px;min-width:0;flex:1 1 160px;max-width:260px}
.list{border-top:1px solid var(--line)}
details{border-bottom:1px solid var(--line)}
summary{list-style:none;cursor:pointer;display:grid;grid-template-columns:76px minmax(0,1.1fr) minmax(0,1.6fr);gap:6px 16px;padding:12px 4px;align-items:baseline}
summary::-webkit-details-marker{display:none}
summary:hover{background:var(--panel)}
.v{font:600 11px/1 ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase}
.v.block{color:var(--block)}.v.review{color:var(--review)}.v.ok{color:var(--ok)}
.name{font:500 14px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.name small{color:var(--mute);font-weight:400}
.why{color:var(--mute);font-size:14px;overflow-wrap:anywhere}
.body{padding:4px 4px 20px 96px}
.path{font:13px/1.6 ui-monospace,monospace;color:var(--mute);margin:0 0 14px;overflow-wrap:anywhere}
.path b{color:var(--ink);font-weight:500}
.f{display:grid;grid-template-columns:76px minmax(0,1fr);gap:2px 12px;margin:0 0 10px}
.f .s{font:600 11px/1.9 ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase}
.s.critical,.s.high{color:var(--block)}.s.medium{color:var(--review)}.s.low{color:var(--mute)}
.f p{margin:0;overflow-wrap:anywhere}.f p+p{color:var(--mute);font-size:14px;grid-column:2}
.facts{display:flex;flex-wrap:wrap;gap:4px 20px;color:var(--mute);font-size:13px;margin:14px 0 0}
.facts a{color:inherit}
h3{font:600 13px/1 ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--mute);margin:40px 0 12px}
table{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:8px 4px;border-bottom:1px solid var(--line)}
th{font-weight:500;color:var(--mute);font-size:12px}
th:first-child,td:first-child{text-align:left;font-family:ui-monospace,monospace;font-size:13px;overflow-wrap:anywhere}
td.b{color:var(--block);font-weight:600}td.r{color:var(--review);font-weight:600}td.z{color:var(--mute)}
.empty{color:var(--mute);padding:20px 4px}
.err{color:var(--block)}
.more{margin:14px 4px;font:inherit;font-size:13px;padding:6px 12px;border:1px solid var(--line);background:transparent;color:var(--ink);border-radius:999px;cursor:pointer}
@media (max-width:640px){.wrap{padding:32px 16px 64px}summary{grid-template-columns:64px minmax(0,1fr)}.why{grid-column:1/-1}.body{padding-left:4px}.f{grid-template-columns:64px minmax(0,1fr)}th:nth-child(2),td:nth-child(2){display:none}}
</style>
</head>
<body>
<div class="wrap" id="app"></div>
<script id="data" type="application/json">__DATA__</script>
<script>
const R = JSON.parse(document.getElementById('data').textContent);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const short = (id) => id.replace(/^(npm|pypi):/, '');
const num = (x) => x == null ? null : x >= 1e6 ? (x/1e6).toFixed(1)+'M' : x >= 1e3 ? Math.round(x/1e3)+'k' : String(x);
const day = (s) => s ? s.slice(0,10) : null;
const tot = R.projects.reduce((a,p)=>({block:a.block+(p.summary?.block||0),review:a.review+(p.summary?.review||0),total:a.total+(p.summary?.total||0)}),{block:0,review:0,total:0});
const state = R.projects.map(() => ({ show: 'flagged', q: '', limit: 60 }));

function pkg(p) {
  const top = p.findings.filter(f => f.severity !== 'low');
  const why = (top.length ? top : p.findings).slice(0,3).map(f => esc(f.title)).join(' · ') || 'no findings';
  const f = p.facts;
  const facts = [
    f.reputation && 'reputation: ' + f.reputation,
    f.weeklyDownloads != null && num(f.weeklyDownloads) + ' downloads/week',
    f.dependents != null && num(f.dependents) + ' dependent packages',
    f.pypiRank && 'PyPI rank #' + f.pypiRank,
    f.stars != null && num(f.stars) + ' stars',
    f.scorecard != null && 'Scorecard ' + f.scorecard,
    f.maintainers.length && 'maintainers: ' + esc(f.maintainers.slice(0,4).join(', ')) + (f.maintainers.length > 4 ? ' +' + (f.maintainers.length-4) : ''),
    f.created && 'first release ' + day(f.created),
    f.lastPublish && 'last release ' + day(f.lastPublish),
    f.latest && f.latest !== p.version && 'latest ' + esc(f.latest),
    f.repo && '<a href="https://' + esc(f.repo) + '" rel="noreferrer">' + esc(f.repo) + '</a>',
  ].filter(Boolean).map(x => '<span>' + x + '</span>').join('');
  const path = p.path.length > 1 ? '<p class="path">' + p.path.map((id,i) => i === p.path.length-1 ? '<b>'+esc(short(id))+'</b>' : esc(short(id))).join(' → ') + '</p>' : '<p class="path">direct dependency</p>';
  return '<details><summary><span class="v '+p.verdict+'">'+p.verdict+'</span><span class="name">'+esc(p.name)+'<small>@'+esc(p.version)+' · '+p.eco+(p.prod?'':' · dev')+'</small></span><span class="why">'+why+'</span></summary><div class="body">'+path+
    (p.allowed ? '<div class="f"><span class="s low">allowed</span><p>'+esc(p.allowed)+'</p></div>' : '') +
    p.findings.map(x => '<div class="f"><span class="s '+x.severity+'">'+x.severity+'</span><p>'+esc(x.title)+'</p>'+(x.detail?'<p>'+esc(x.detail)+'</p>':'')+'</div>').join('') +
    '<div class="facts">'+facts+'</div></div></details>';
}

function project(pr, i) {
  if (pr.error) return '<section><h2>'+esc(pr.label)+'</h2><p class="sub err">Could not be scanned: '+esc(pr.error)+'</p></section>';
  const st = state[i], s = pr.summary;
  const q = st.q.toLowerCase();
  const rows = pr.packages.filter(p => (st.show === 'all' || (st.show === 'flagged' ? p.verdict !== 'ok' : p.verdict === st.show)) && (!q || p.id.toLowerCase().includes(q) || p.path.some(x => x.toLowerCase().includes(q))));
  const btn = (k, label) => '<button data-p="'+i+'" data-show="'+k+'" aria-pressed="'+(st.show===k)+'">'+label+'</button>';
  const bad = pr.roots.filter(r => r.block || r.review);
  return '<section><h2>'+esc(pr.label)+'</h2><p class="sub">'+esc(pr.type)+' · '+pr.roots.length+' direct dependencies'+(pr.note?' · '+esc(pr.note):'')+'</p>'+
    '<div class="tally"><span><b>'+s.total+'</b>packages in the tree</span><span class="t-block"><b>'+s.block+'</b>block</span><span class="t-review"><b>'+s.review+'</b>review</span><span class="t-ok"><b>'+s.ok+'</b>ok</span></div>'+
    '<div class="bar">'+btn('flagged','Block + review')+btn('block','Block')+btn('review','Review')+btn('all','Everything')+'<input data-p="'+i+'" type="search" placeholder="Filter by name or parent" value="'+esc(st.q)+'" aria-label="Filter packages"></div>'+
    '<div class="list">'+(rows.length ? rows.slice(0, st.limit).map(pkg).join('') : '<p class="empty">Nothing here.</p>')+'</div>'+
    (rows.length > st.limit ? '<button class="more" data-p="'+i+'" data-more="1">Show '+Math.min(200, rows.length - st.limit)+' more of '+(rows.length - st.limit)+'</button>' : '')+
    (bad.length ? '<h3>What each direct dependency drags in</h3><table><thead><tr><th>Direct dependency</th><th>Packages</th><th>Block</th><th>Review</th></tr></thead><tbody>'+
      bad.map(r => '<tr><td>'+esc(short(r.id))+(r.kind==='dev'?' <small>dev</small>':'')+'</td><td>'+r.total+'</td><td class="'+(r.block?'b':'z')+'">'+r.block+'</td><td class="'+(r.review?'r':'z')+'">'+r.review+'</td></tr>').join('')+'</tbody></table>' : '')+
    '</section>';
}

function render(keepFocus) {
  const cls = tot.block ? 'block' : tot.review ? 'review' : 'ok';
  const lede = tot.block ? 'packages fail the trust policy and should not stay in the tree.' : tot.review ? 'packages need a human look. Nothing is blocked.' : 'Every package in the tree passes the trust policy.';
  document.getElementById('app').innerHTML = '<h1>depsentry · dependency trust report</h1><div class="head"><div class="big '+cls+'">'+(tot.block || tot.review || '✓')+'</div><div><p class="lede">'+lede+'</p><p class="meta">'+tot.total+' packages across '+R.projects.length+' manifest'+(R.projects.length===1?'':'s')+' · '+tot.review+' to review · generated '+R.generatedAt.slice(0,16).replace('T',' ')+' UTC</p></div></div>'+R.projects.map(project).join('');
  if (keepFocus != null) { const el = document.querySelector('input[data-p="'+keepFocus+'"]'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-p]'); if (!b) return;
  const st = state[b.dataset.p];
  if (b.dataset.more) st.limit += 200; else { st.show = b.dataset.show; st.limit = 60; }
  render();
});
document.addEventListener('input', (e) => { if (e.target.matches('input[data-p]')) { state[e.target.dataset.p].q = e.target.value; render(e.target.dataset.p); } });
render();
</script>
</body>
</html>`;

export const renderHtml = (report) => PAGE.replace('__DATA__', () => JSON.stringify(report).replace(/</g, '\\u003c'));
