"use strict";

function graphAdjacency(nodes, edges) {
  const adj = new Map(Array.from(nodes.keys(), (id) => [id, []]));
  for (const edge of edges) {
    adj.get(edge.a).push({ to: edge.b, edge });
    adj.get(edge.b).push({ to: edge.a, edge });
  }
  return adj;
}

function graphZoom(camera, factor, x, y, min, max) {
  const k = Math.max(min, Math.min(max, camera.k * factor));
  const ratio = k / camera.k;
  return { k, x: x - (x - camera.x) * ratio, y: y - (y - camera.y) * ratio };
}

function graphFit(bounds, viewport, { paddingX, paddingY = paddingX, min, max }) {
  const width = bounds.maxX - bounds.minX, height = bounds.maxY - bounds.minY;
  const k = Math.max(min, Math.min(max, (viewport.width - paddingX) / width, (viewport.height - paddingY) / height));
  return { k, x: (viewport.width - width * k) / 2 - bounds.minX * k, y: (viewport.height - height * k) / 2 - bounds.minY * k };
}

function graphDrag(start, dx, dy, scale = 1) {
  return { x: start.x + dx / scale, y: start.y + dy / scale };
}

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}

const radiusOf = (node) => 15 + Math.min(12, node.degree * 1.5);

function forceGraphLayout(graph, opts = {}) {
  const list = Array.from(graph.nodes.values());
  const n = list.length;
  if (!n) return;
  const centre = opts.centre || new Map();
  const radius = opts.radius || radiusOf;
  const origin = opts.origin || { x: 0, y: 0 };
  const k = opts.k || 110;
  const iterations = opts.iterations || (n > 2000 ? 45 : n > 500 ? 90 : n > 250 ? 160 : 260);
  const idx = new Map(list.map((x, i) => [x.id, i]));
  const pairs = graph.edges.map((e) => [idx.get(e.a), idx.get(e.b)]);
  const dx = new Float64Array(n), dy = new Float64Array(n);
  for (let it = 0; it < iterations; it++) {
    const t = (opts.temp || k * 0.6) * (1 - it / iterations) + 0.5;
    dx.fill(0); dy.fill(0);
    // Repulsion has a finite range, so only nodes in neighboring grid cells can interact.
    const cellSize = Math.max(k * 5, 76);
    const cells = n > 500 ? new Map() : null;
    if (cells) for (let i = 0; i < n; i++) {
      const node = list[i], key = Math.floor(node.x / cellSize) + "," + Math.floor(node.y / cellSize);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(i);
    }
    for (let i = 0; i < n; i++) {
      const a = list[i];
      let candidates;
      if (cells) {
        candidates = [];
        const x = Math.floor(a.x / cellSize), y = Math.floor(a.y / cellSize);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
          const cell = cells.get((x + ox) + "," + (y + oy));
          if (cell) for (const j of cell) if (j > i) candidates.push(j);
        }
      }
      const count = candidates ? candidates.length : n - i - 1;
      for (let p = 0; p < count; p++) {
        const j = candidates ? candidates[p] : i + 1 + p;
        const b = list[j];
        let ex = a.x - b.x, ey = a.y - b.y, d2 = ex * ex + ey * ey;
        if (d2 < 0.01) { ex = (hash(a.id + j) - 0.5); ey = (hash(b.id + i) - 0.5); d2 = ex * ex + ey * ey + 0.01; }
        const d = Math.sqrt(d2), need = radius(a) + radius(b) + 22;
        if (d > k * 5 && d > need) continue;
        let f = (k * k) / d;
        if (d < need) f += (need - d) * 3;
        dx[i] += (ex / d) * f; dy[i] += (ey / d) * f;
        dx[j] -= (ex / d) * f; dy[j] -= (ey / d) * f;
      }
    }
    for (const [i, j] of pairs) {
      const a = list[i], b = list[j];
      const ex = a.x - b.x, ey = a.y - b.y, d = Math.sqrt(ex * ex + ey * ey) || 0.01;
      const f = (d * d) / k * 0.85;
      dx[i] -= (ex / d) * f; dy[i] -= (ey / d) * f;
      dx[j] += (ex / d) * f; dy[j] += (ey / d) * f;
    }
    for (let i = 0; i < n; i++) {
      const a = list[i];
      const c = centre.get(a.category);
      if (c) { dx[i] += (c.x - a.x) * 0.9; dy[i] += (c.y - a.y) * 0.9; }
      dx[i] += (origin.x - a.x) * 0.12; dy[i] += (origin.y - a.y) * 0.12; // keep the whole from drifting
      if (a.fixed) continue;
      const d = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 0.01, s = Math.min(d, t) / d;
      a.x += dx[i] * s; a.y += dy[i] * s;
    }
  }
}

module.exports = { graphAdjacency, graphZoom, graphFit, graphDrag, hash, radiusOf, forceGraphLayout };
