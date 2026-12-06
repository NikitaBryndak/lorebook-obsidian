#!/usr/bin/env node
"use strict";

// Benchmark for the pure parts of the Local graph: building the world graph, laying out one entry's circles, the
// name list, and the per-frame thread geometry. Run: node scripts/bench-local-graph.js [--json]
// It builds synthetic worlds of 300 and 1500 entries (plus one hub with 40 and one with 300 ties) and prints the
// median time of each step. Nothing here touches Obsidian; the DOM and animation costs cannot be measured in Node.
const Module = require("module");
const path = require("path");

const realLoad = Module._load;
Module._load = function (request) {
  if (request === "obsidian") return { ItemView: class {}, TFile: class {}, Plugin: class {}, Notice: class {}, setIcon() {}, parseYaml() { return {}; } };
  return realLoad.apply(this, arguments);
};

const LG = require(path.join(__dirname, "..", "src", "local-graph.js"));
const H = LG.azurLocalGraph.helpers;
const { buildWorldGraph } = require(path.join(__dirname, "..", "src", "world-graph-model.js"));
const { hash } = require(path.join(__dirname, "..", "src", "graph-core.js"));

const NAMES = ["Aldric", "Brenna", "Corin", "Darcia", "Edric", "Faye", "Gareth", "Helena", "Ivo", "Jessa", "Kael", "Lyra", "Mira", "Nolan", "Orla", "Pike"];
const CATS = ["Character", "Character", "Character", "Character", "Faction", "Location", "Item", "Event"];
const link = (n) => "[[" + n + "]]";

// A world of `n` entries. Ties are chosen with the same hash on every run, so the world is the same every time.
function makeWorld(n, hubs) {
  const name = (i) => NAMES[i % NAMES.length] + " " + NAMES[(i * 7 + 3) % NAMES.length] + " " + i;
  const entries = [];
  const keys = ["friends", "enemies", "family", "allies", "respect", "rivals", "siblings", "romantic"];
  for (let i = 0; i < n; i++) {
    const fm = { category: CATS[i % CATS.length], type: "x", start: String(100 + (i % 400)), cover_image: "[[pic" + (i % 50) + ".png]]" };
    const ties = 2 + Math.floor(hash("t" + i) * 5);
    for (let t = 0; t < ties; t++) {
      const j = Math.floor(hash("j" + i + ":" + t) * n);
      if (j === i) continue;
      const k = keys[Math.floor(hash("k" + i + ":" + t) * keys.length)];
      (fm[k] ||= []).push(link(name(j)));
    }
    entries.push({ path: name(i) + ".md", name: name(i), category: fm.category, type: "x", fm });
  }
  for (const [hub, count] of hubs) {
    const e = entries[hub], fm = e.fm;
    e.category = fm.category = "Faction";
    fm.members = [];
    for (let t = 1; t <= count && t < n; t++) fm.members.push(link(name((hub + t * 3) % n)));
  }
  const known = new Map(entries.map((e) => [e.name, e.path]));
  const resolve = (target) => known.get(target);
  return { entries, resolve, name: (i) => name(i) + ".md" };
}

function time(fn, runs) {
  fn();   // warm up
  const t = [];
  for (let i = 0; i < runs; i++) { const s = process.hrtime.bigint(); fn(); t.push(Number(process.hrtime.bigint() - s) / 1e6); }
  t.sort((a, b) => a - b);
  return t[Math.floor(t.length / 2)];
}

const collator = new Intl.Collator();
const results = {};
for (const n of [300, 1500]) {
  const w = makeWorld(n, [[1, 40], [2, 300]]);
  const row = (results[n] = {});
  let graph;
  row["build graph"] = time(() => { graph = buildWorldGraph(w.entries, w.resolve, { showUnresolved: false }); }, n > 500 ? 5 : 15);
  row.edges = graph.edges.length;
  const median = w.name(Math.floor(n / 2) + 5), hub40 = w.name(1), hub300 = w.name(2);
  for (const [label, id] of [["typical entry", median], ["hub of 40", hub40], ["hub of 300", hub300]]) {
    row["layout, " + label] = time(() => LG.localLayout(graph, id, { reach: 2, aspect: 1.4 }), 25);
    row["layout, " + label + ", 1 circle"] = time(() => LG.localLayout(graph, id, { reach: 1, aspect: 1.4 }), 25);
  }
  row["name list (sort + options)"] = time(() => {
    const out = [...graph.nodes.values()].sort((a, b) => a.name.localeCompare(b.name)).map((x) => x.name);
    return out.length;
  }, 15);
  row["default focus"] = time(() => LG.defaultFocus(graph, ""), 25);
  // what setHot does for the hub of 300: decide for every drawn node whether it is next to the hovered one
  const lay = LG.localLayout(graph, hub300, { reach: 2, aspect: 1.4 });
  row["drawn nodes, hub of 300"] = lay.nodes.length;
  row["drawn edges, hub of 300"] = lay.edges.length;
  const ids = lay.nodes.map((p) => p.id);
  row["hover: neighbour test, hub of 300 (old)"] = time(() => {
    let c = 0;
    for (const nid of ids) if ((graph.adj.get(hub300) || []).some((x) => x.to === nid)) c++;
    return c;
  }, 25);
  if (H.neighbourSet) {
    row["hover: neighbour test, hub of 300 (new)"] = time(() => {
      const near = H.neighbourSet(graph, hub300);
      let c = 0;
      for (const nid of ids) if (near.has(nid)) c++;
      return c;
    }, 25);
  }
  if (H.fmSignature) {
    row["rebuild extra: signature of every entry (new)"] = time(() => { for (const e of w.entries) H.fmSignature(e.fm); }, 15);
    const one = w.entries[7].fm;
    row["a note changed: decide whether to rebuild (new)"] = time(() => H.changeMatters(H.fmSignature(one), H.fmSignature(one)), 2000);
  }
  // what a frame writes to the page when the picture is at rest or swaying, for the hub of 300
  const centreThreads = lay.edges.filter((e) => e.tier === "centre").length;
  row["page writes per frame, hub of 300, old (every frame, always)"] = lay.nodes.length * 4 + lay.edges.length * 2 + centreThreads + 1;
  row["page writes per frame, hub of 300, new, drift on"] = lay.nodes.length + lay.edges.length + centreThreads;
  row["page writes per frame, hub of 300, new, at rest"] = 0;
  // the geometry the frame loop works out for every thread of the hub (pure part of tick)
  if (H.threadGeometry) {
    const centreEdges = lay.edges.filter((e) => e.tier === "centre");
    const at = new Map(lay.nodes.map((p) => [p.id, { x: p.x, y: p.y, dx: 1, dy: 2, s: 1 }]));
    const out = {};
    row["frame: thread geometry for " + centreEdges.length + " threads"] = time(() => {
      for (const { edge } of centreEdges) H.threadGeometry(at.get(edge.a), at.get(edge.b), 0.1, 0.4, 3.1, 1, 0.5, out);
    }, 200);
  }
}

if (process.argv.includes("--json")) console.log(JSON.stringify(results, null, 1));
else for (const n of Object.keys(results)) {
  console.log("\n" + n + " entries");
  for (const [k, v] of Object.entries(results[n])) console.log("  " + k.padEnd(64) + (typeof v === "number" && !Number.isInteger(v) ? v.toFixed(3) + " ms" : v));
}
