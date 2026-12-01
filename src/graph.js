export const pypiName = (n) => n.toLowerCase().replace(/[-_.]+/g, '-');

export class Graph {
  nodes = new Map();
  roots = new Map(); // id -> 'prod' | 'dev'

  add(n) {
    const name = n.eco === 'pypi' ? pypiName(n.name) : n.name;
    const id = `${n.eco}:${name}@${n.version}`;
    const ex = this.nodes.get(id);
    if (ex) {
      ex.hasInstallScript ||= !!n.hasInstallScript;
      if (n.source && n.source !== 'registry') ex.source = n.source;
      return id;
    }
    this.nodes.set(id, { source: 'registry', ...n, name, id, deps: new Set() });
    return id;
  }

  link(from, to) {
    if (from !== to) this.nodes.get(from)?.deps.add(to);
  }

  addRoot(id, kind = 'prod') {
    if (this.roots.get(id) !== 'prod') this.roots.set(id, kind);
  }

  reach(startIds) {
    const parent = new Map(startIds.map((id) => [id, null]));
    const queue = [...startIds];
    for (let i = 0; i < queue.length; i++) {
      for (const d of this.nodes.get(queue[i])?.deps ?? []) {
        if (!parent.has(d) && this.nodes.has(d)) {
          parent.set(d, queue[i]);
          queue.push(d);
        }
      }
    }
    return parent;
  }

  // Sets node.prod, node.direct and node.path (shortest chain from a direct dependency).
  analyze() {
    const prodRoots = [...this.roots].filter(([, k]) => k === 'prod').map(([id]) => id);
    const devRoots = [...this.roots].filter(([, k]) => k === 'dev').map(([id]) => id);
    const prod = this.reach(prodRoots);
    const all = this.reach([...prodRoots, ...devRoots]);
    for (const n of this.nodes.values()) {
      n.prod = prod.has(n.id);
      n.direct = this.roots.has(n.id);
      n.orphan = !all.has(n.id);
      const parents = n.prod ? prod : all;
      const chain = [];
      for (let cur = n.id; cur != null && parents.has(cur); cur = parents.get(cur)) chain.unshift(cur);
      n.path = chain.length ? chain : [n.id];
    }
    return this;
  }
}
