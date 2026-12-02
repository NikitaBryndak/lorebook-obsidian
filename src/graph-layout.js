"use strict";

const { forceGraphLayout, hash, radiusOf } = require("./graph-core");

const TURN = 2 * Math.PI;
const GAP = 36;

function defaultGeometry(node) {
  const frame = radiusOf(node) + 3;
  return {
    frame,
    halfWidth: Math.max(frame, Array.from(node.name).length * 3.5) + 5,
    top: frame + 5,
    bottom: frame + 21,
  };
}

function overlap(a, b) {
  return Math.abs(a.x - b.x) < a.halfWidth + b.halfWidth &&
    a.y - a.top < b.y + b.bottom && b.y - b.top < a.y + a.bottom;
}

function side(a, b, p) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function opposite(a, b) {
  return (a > 1e-7 && b < -1e-7) || (b > 1e-7 && a < -1e-7);
}

function crosses({ a, b }, { a: c, b: d }) {
  return a !== c && a !== d && b !== c && b !== d &&
    opposite(side(a, b, c), side(a, b, d)) && opposite(side(c, d, a), side(c, d, b));
}

function obscures({ a, b }, node) {
  if (node === a || node === b) return false;
  const r = node.frame + 3;
  if (Math.min(a.x, b.x) > node.x + r || Math.max(a.x, b.x) < node.x - r ||
      Math.min(a.y, b.y) > node.y + r || Math.max(a.y, b.y) < node.y - r) return false;
  return Math.abs(side(a, b, node)) <= r * (Math.abs(b.x - a.x) + Math.abs(b.y - a.y));
}

// Balance cleaner threads with enough room to read the cards they connect.
const clutter = ([overlaps, crossings, obstructions]) => 8 * overlaps + 2 * crossings + obstructions;

function better(a, b) {
  const difference = clutter(a) - clutter(b);
  if (difference) return difference < 0;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return a[3] < b[3] - 1e-5;
}

// When one card moves, only its overlaps, its incident edges and edges passing through it can change.
function score(nodes, edges, moving = null) {
  let overlaps = 0, crossings = 0, obstructions = 0, length = 0;
  if (moving) {
    for (const node of nodes) if (node !== moving && overlap(moving, node)) overlaps++;
    for (const edge of edges) if (obscures(edge, moving)) obstructions++;
  } else {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = 0; j < i; j++) if (overlap(nodes[i], nodes[j])) overlaps++;
    }
  }
  const changed = moving ? moving.edges : edges;
  for (let i = 0; i < changed.length; i++) {
    const edge = changed[i];
    const distance = Math.hypot(edge.a.x - edge.b.x, edge.a.y - edge.b.y);
    // Leave room for the visible thread and its arrow outside the two frames.
    length += (distance - edge.a.frame - edge.b.frame - 55) ** 2;
    for (const node of nodes) if (obscures(edge, node)) obstructions++;
    const limit = moving ? edges.length : i;
    for (let j = 0; j < limit; j++) if (crosses(edge, edges[j])) crossings++;
  }
  return [overlaps, crossings, obstructions, length];
}

function refine(nodes, edges, passes) {
  const directions = Array.from({ length: 8 }, (_, i) => [Math.cos(i * TURN / 8), Math.sin(i * TURN / 8)]);
  for (const step of [96, 48, 24, 12].slice(0, passes)) {
    for (const node of nodes) {
      const { x, y } = node;
      let best = score(nodes, edges, node), bestX = x, bestY = y;
      for (const [dx, dy] of directions) {
        node.x = x + step * dx;
        node.y = y + step * dy;
        const next = score(nodes, edges, node);
        if (better(next, best)) {
          best = next;
          bestX = node.x;
          bestY = node.y;
        }
      }
      node.x = bestX;
      node.y = bestY;
    }
  }
}

function arrange(nodes, edges) {
  if (nodes.length < 2) return;
  const graph = {
    nodes: new Map(nodes.map((node) => [node.id, node])),
    edges: edges.map(({ a, b }) => ({ a: a.id, b: b.id })),
  };
  // Exact crossing and obstruction counts are quadratic in the number of lines.
  // On large components, use the bounded force layout directly.
  if (nodes.length + edges.length > 2000) {
    forceGraphLayout(graph, { iterations: 30 });
    return;
  }
  const snapshot = () => nodes.map(({ x, y }) => [x, y]);
  const original = snapshot();
  const initial = score(nodes, edges);
  let best = original, bestScore = initial;
  const work = (nodes.length + edges.length) ** 2;
  const attempts = work > 4e6 ? 1 : work > 180000 ? 2 : 4;
  const passes = work > 4e6 ? 0 : work > 1e6 ? 1 : work > 180000 ? 2 : 4;
  const iterations = Math.max(12, Math.min(140, Math.floor(2400000 / nodes.length ** 2)));
  const x = nodes.reduce((sum, node) => sum + node.x, 0) / nodes.length;
  const y = nodes.reduce((sum, node) => sum + node.y, 0) / nodes.length;
  const centre = new Map();
  const origin = { x, y };

  for (let attempt = 0; attempt < attempts; attempt++) {
    nodes.forEach((node, i) => {
      const angle = hash(node.id + "/" + attempt) * TURN;
      const radius = 80 * Math.sqrt(nodes.length) * (0.35 + hash(attempt + "/" + node.id) * 0.65);
      node.x = attempt ? x + Math.cos(angle) * radius : original[i][0];
      node.y = attempt ? y + Math.sin(angle) * radius : original[i][1];
    });
    // Reuse the force solver with attraction to categories disabled.
    if (attempt || passes === 0) forceGraphLayout(graph, { centre, origin, iterations });
    refine(nodes, edges, passes);
    const next = score(nodes, edges);
    // Keep the old layout if a new candidate trades extra overlaps for fewer crossings, or vice versa.
    if (next[0] <= initial[0] && next[1] <= initial[1] && better(next, bestScore)) {
      best = snapshot();
      bestScore = next;
    }
  }
  nodes.forEach((node, i) => { [node.x, node.y] = best[i]; });
}

function extent(nodes) {
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const n of nodes) {
    box.left = Math.min(box.left, n.x - n.halfWidth);
    box.right = Math.max(box.right, n.x + n.halfWidth);
    box.top = Math.min(box.top, n.y - n.top);
    box.bottom = Math.max(box.bottom, n.y + n.bottom);
  }
  return box;
}

function pack(groups) {
  const boxes = groups.map((nodes) => ({ nodes, ...extent(nodes) }));
  const width = (box) => box.right - box.left + GAP;
  const height = (box) => box.bottom - box.top + GAP;
  const area = boxes.reduce((sum, box) => sum + width(box) * height(box), 0);
  boxes.sort((a, b) => height(b) - height(a));
  const target = Math.sqrt(area * 1.5);
  let x = 0, y = 0, row = 0;
  for (const box of boxes) {
    if (x && x + width(box) > target) {
      x = 0;
      y += row;
      row = 0;
    }
    for (const node of box.nodes) {
      node.x += x - box.left;
      node.y += y - box.top;
    }
    x += width(box);
    row = Math.max(row, height(box));
  }
}

function tidyLayout(graph, shown, geometry = defaultGeometry) {
  const byId = new Map(Array.from(shown.nodes).sort().map((id) => {
    const node = graph.nodes.get(id);
    return [id, { id, degree: node.degree, x: node.x, y: node.y, ...geometry(node), edges: [] }];
  }));
  for (const edge of shown.edges) {
    const a = byId.get(edge.a), b = byId.get(edge.b);
    const line = { a, b };
    a.edges.push(line);
    b.edges.push(line);
  }
  const groups = [], seen = new Set();
  for (const node of byId.values()) {
    if (seen.has(node)) continue;
    const group = [node];
    seen.add(node);
    for (const member of group) {
      for (const edge of member.edges) {
        const next = edge.a === member ? edge.b : edge.a;
        if (seen.has(next)) continue;
        seen.add(next);
        group.push(next);
      }
    }
    groups.push(group);
  }

  for (const group of groups) {
    const edges = group.flatMap((node) => node.edges.filter((edge) => edge.a === node));
    arrange(group, edges);
  }
  if (groups.length > 1) pack(groups);
  for (const node of byId.values()) {
    const original = graph.nodes.get(node.id);
    original.x = node.x;
    original.y = node.y;
  }
}

module.exports = { tidyLayout };
