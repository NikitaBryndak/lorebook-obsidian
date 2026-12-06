"use strict";

const { azurFamily } = require("./family-tree");
const { azurRelations } = require("./relations-wheel");
const { azurIsEntryFm, azurOutputFolder, azurScope } = require("./world-scope");

// ---------- Boards: Obsidian canvases made from the entries ----------
// A board is an ordinary .canvas file that you can move around, add notes to and draw on. Two kinds can
// be made for the open entry: its relations (grouped by kind, threads coloured and labelled) and its family
// (generations as rows). Nothing in your notes changes; a new canvas file is written.
const azurBoards = (function () {
"use strict";

// Canvas colour presets: 1 red, 2 orange, 3 yellow, 4 green, 5 cyan, 6 purple. The look maps them onto the pigments.
const KIND_COLOUR = { enemies: "1", afraid_of: "2", respect: "3", friends: "4", complicated: "5", family: "6", deep_hatred: "#2a1e14", romantic: "#8f3247", ownership: "#21747a" };
// The three kinds with a fixed hex take the look's colour when the board is written: the --azr-<kind> tokens on the body
// (classic, or the v2 look in use), so a thread stays visible on a dark canvas. The hex above is the fallback.
const TOKEN_KINDS = ["deep_hatred", "romantic", "ownership"];
function hexOf(css) {
  const t = String(css || "").trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(t);
  if (m) return "#" + m[1].split("").map((c) => c + c).join("");
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(t);
  if (m) return "#" + m[1];
  m = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/.exec(t);
  if (m) return "#" + [m[1], m[2], m[3]].map((n) => Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, "0")).join("");
  return null;
}
// read: (name) => the value of a custom property. Returns only the kinds it could resolve to a hex.
function lookColours(read) {
  const out = {};
  if (typeof read !== "function") return out;
  for (const k of TOKEN_KINDS) {
    let hex = null;
    try { hex = hexOf(read("--azr-" + k)); } catch (e) { hex = null; }
    if (hex) out[k] = hex;
  }
  return out;
}
function documentColours() {
  if (typeof document === "undefined" || !document.body || typeof getComputedStyle !== "function") return {};
  const cs = getComputedStyle(document.body);
  return lookColours((name) => cs.getPropertyValue(name));
}
function colourFor(kind, colours) { return (colours && colours[kind]) || KIND_COLOUR[kind]; }
const KIND_LABEL = { enemies: "Enemies", deep_hatred: "Deep hatred", respect: "Respect", family: "Family", friends: "Friends", afraid_of: "Afraid of", romantic: "Romantic", complicated: "Complicated", ownership: "Ownership" };
const CARD_W = 280, CARD_H = 200, GAP = 24, PAD = 36, HEAD = 28;

function makeIds() {
  let n = 0;
  return () => { n++; return (n.toString(16).padStart(4, "0") + Math.random().toString(16).slice(2) + "0000000000000000").slice(0, 16); };
}

function overlaps(a, b, margin) {
  return a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin;
}

// wheel: the result of buildWheel for the open entry. Returns { nodes, edges } for a canvas file.
function relationBoard(wheel, opts) {
  opts = opts || {};
  const id = opts.id || makeIds();
  const colours = opts.colours || documentColours();
  const nodes = [], edges = [];
  const centre = wheel && wheel.center;
  if (!centre) return { nodes, edges };
  const cw = 380, ch = 280;
  const cId = id();
  nodes.push({ id: cId, type: "file", file: centre.path, x: -cw / 2, y: -ch / 2, width: cw, height: ch });

  const byKind = new Map();
  for (const n of wheel.nodes) {
    const k = n.out || n.in;
    if (!k) continue;
    if (!byKind.has(k)) byKind.set(k, []);
    byKind.get(k).push(n);
  }
  const kinds = Array.from(byKind.keys()).sort((a, b) => byKind.get(b).length - byKind.get(a).length || String(a).localeCompare(String(b)));
  const groups = kinds.map((k) => {
    const n = byKind.get(k).length, cols = n > 6 ? 3 : n > 1 ? 2 : 1, rows = Math.ceil(n / cols);
    return { k, list: byKind.get(k), cols, w: cols * CARD_W + (cols - 1) * GAP + 2 * PAD, h: rows * CARD_H + (rows - 1) * GAP + 2 * PAD + HEAD };
  });

  // Groups sit round the entry on an ellipse, pushed outwards until none touch.
  const maxW = Math.max(0, ...groups.map((g) => g.w)), maxH = Math.max(0, ...groups.map((g) => g.h));
  let scale = 1;
  const place = (s) => groups.map((g, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, groups.length);
    const rx = (cw / 2 + maxW / 2 + 160) * s, ry = (ch / 2 + maxH / 2 + 160) * s;
    return { x: rx * Math.cos(a) - g.w / 2, y: ry * Math.sin(a) - g.h / 2, w: g.w, h: g.h };
  });
  let boxes = place(scale);
  const clash = (bs) => {
    const c = { x: -cw / 2, y: -ch / 2, w: cw, h: ch };
    for (let i = 0; i < bs.length; i++) {
      if (overlaps(bs[i], c, 60)) return true;
      for (let j = i + 1; j < bs.length; j++) if (overlaps(bs[i], bs[j], 60)) return true;
    }
    return false;
  };
  for (let t = 0; t < 60 && clash(boxes); t++) { scale *= 1.08; boxes = place(scale); }

  groups.forEach((g, i) => {
    const b = boxes[i];
    nodes.push({ id: id(), type: "group", label: KIND_LABEL[g.k] || g.k, color: colourFor(g.k, colours), x: Math.round(b.x), y: Math.round(b.y), width: g.w, height: g.h });
    g.list.forEach((n, j) => {
      const nx = Math.round(b.x + PAD + (j % g.cols) * (CARD_W + GAP)), ny = Math.round(b.y + PAD + HEAD + Math.floor(j / g.cols) * (CARD_H + GAP));
      const nId = id();
      nodes.push({ id: nId, type: "file", file: n.path, x: nx, y: ny, width: CARD_W, height: CARD_H });
      const dx = nx + CARD_W / 2, dy = ny + CARD_H / 2;
      const horizontal = Math.abs(dx) / cw > Math.abs(dy) / ch;
      const fromSide = horizontal ? (dx > 0 ? "right" : "left") : (dy > 0 ? "bottom" : "top");
      const toSide = { right: "left", left: "right", bottom: "top", top: "bottom" }[fromSide];
      const key = String(n.outKey || n.inKey || g.k).replace(/_/g, " ");
      const edge = { id: id(), fromNode: cId, fromSide, toNode: nId, toSide, color: colourFor(g.k, colours), label: key };
      if (!n.out && n.in) { edge.fromNode = nId; edge.fromSide = toSide; edge.toNode = cId; edge.toSide = fromSide; }
      else if (n.out && n.in) edge.fromEnd = "arrow";
      edges.push(edge);
    });
  });

  // a casefile card above everything, written with the card kinds the look knows
  const all = nodes.filter((n) => n.type !== "file" || n.id === cId);
  const minX = Math.min(...all.map((n) => n.x)), minY = Math.min(...all.map((n) => n.y));
  nodes.push({
    id: id(), type: "text", x: minX, y: minY - 220, width: 440, height: 170,
    text: "# " + centre.name + "\n> [!evidence] Casefile\n> Made from the relations of " + centre.name + ". Move the cards, add notes, draw new threads.\n\n#unverified",
  });
  return { nodes, edges };
}

// tree: the result of computeTree (not empty). Generations are rows; the order inside a row comes from the family layout.
function familyBoard(tree, opts) {
  opts = opts || {};
  const id = opts.id || makeIds();
  const colours = opts.colours || documentColours();
  const nodes = [], edges = [];
  if (!tree || tree.empty || !tree.layout) return { nodes, edges };
  const { graph, layers, layout } = tree;
  const unions = opts.unions || describeUnions(tree);
  const W = 280, H = 170, VGAP = 150;
  // spread the layout's x positions so that neighbours in a row clear one card width
  let minDx = Infinity;
  for (const row of layers) {
    const xs = row.map((p) => layout.nodes.get(p)).filter(Boolean).map((n) => n.x + n.w / 2).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > 1) minDx = Math.min(minDx, xs[i] - xs[i - 1]);
  }
  const k = Number.isFinite(minDx) ? Math.max(1, (W + 50) / minDx) : 1;
  const ids = new Map(), pos = new Map();
  layers.forEach((row, gi) => {
    for (const p of row) {
      const ln = layout.nodes.get(p), gnode = graph.nodes.get(p);
      if (!ln || !gnode) continue;
      const x = Math.round((ln.x + ln.w / 2) * k - W / 2), y = gi * (H + VGAP);
      const nid = id();
      ids.set(p, nid);
      pos.set(p, { x, y });
      if (gnode.missing) nodes.push({ id: nid, type: "text", x, y, width: W, height: 90, text: "## " + gnode.name + "\nNo note yet.\n\n#unverified" });
      else nodes.push({ id: nid, type: "file", file: p, x, y, width: W, height: H });
    }
  });
  // parent to child threads
  for (const [p, n] of graph.nodes) {
    if (!ids.has(p)) continue;
    for (const c of n.children) {
      if (!ids.has(c)) continue;
      edges.push({ id: id(), fromNode: ids.get(p), fromSide: "bottom", toNode: ids.get(c), toSide: "top" });
    }
  }
  // unions: a thread between the two, labelled with the years
  for (const u of unions) {
    if (!ids.has(u.a) || !ids.has(u.b)) continue;
    const pa = pos.get(u.a), pb = pos.get(u.b);
    const sameRow = pa.y === pb.y;
    let fromNode = ids.get(u.a), toNode = ids.get(u.b), from = pa, to = pb;
    if (pa.x > pb.x) { fromNode = ids.get(u.b); toNode = ids.get(u.a); from = pb; to = pa; }
    const adjacent = sameRow && Math.abs(to.x - from.x) < 2 * (W + 80);
    const e = {
      id: id(), fromNode, fromSide: adjacent ? "right" : "bottom", toNode, toSide: adjacent ? "left" : "bottom",
      color: u.kind === "partner" ? "5" : u.kind === "lover" ? colourFor("romantic", colours) : "3", toEnd: "none",
    };
    if (u.label) e.label = u.label;
    edges.push(e);
  }
  const xs = nodes.map((n) => n.x);
  nodes.push({
    id: id(), type: "text", x: Math.min(...xs), y: -260, width: 440, height: 170,
    text: "# Family of " + (opts.name || "the entry") + "\n> [!evidence] Family board\n> Rows are generations. Gold threads join married couples, cyan ones partners, rose ones lovers.\n\n#confirmed",
  });
  return { nodes, edges };
}

function describeUnions(tree) {
  const out = [];
  const set = tree.set;
  const seen = new Set();
  for (const u of tree.graph.unions.values()) {
    if (set && !(set.has(u.a) && set.has(u.b))) continue;
    const key = u.a + "|" + u.b;
    if (seen.has(key)) continue;
    seen.add(key);
    const years = [u.start, u.end].map((y) => (y === null || y === undefined ? "" : String(y)));
    let label = u.kind === "partner" ? "partners" : u.kind === "lover" ? "lovers" : "married";
    if (years[0]) label = (u.kind === "partner" ? "p. " : u.kind === "lover" ? "l. " : "m. ") + years[0] + (years[1] ? ", " + (u.divorced ? "div. " : "to ") + years[1] : "");
    out.push({ a: u.a, b: u.b, kind: u.kind, label });
  }
  return out;
}

// Write a board next to an entry's home: the Boards folder, or the excluded folder the entry lives in (the demo).
async function writeBoard(plugin, anyPath, name, board) {
  const app = plugin.app;
  const ex = (Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : []).filter(Boolean).map((p) => String(p).replace(/\/+$/, ""));
  const folder = ex.find((p) => anyPath.startsWith(p + "/")) || azurOutputFolder(plugin.settings, "boardFolder", "Boards");
  if (!app.vault.getAbstractFileByPath(folder)) { try { await app.vault.createFolder(folder); } catch (e) { /* already there */ } }
  let path = folder + "/" + name + ".canvas";
  for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = folder + "/" + name + " " + i + ".canvas";
  return app.vault.create(path, JSON.stringify(board, null, "	"));
}

function azurBoardsSetup(plugin) {
  const obsidian = require("obsidian");
  const { TFile, Notice } = obsidian;
  const app = plugin.app;
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const catOf = (fm) => { const c = fm && fm.category; const v = Array.isArray(c) ? c[0] : c; return v ? String(v) : ""; };
  const activeEntry = () => {
    const f = app.workspace.getActiveFile();
    if (!(f instanceof TFile) || f.extension !== "md" || !azurIsEntryFm(fmOf(f))) { new Notice("Open a Lorebook entry first."); return null; }
    return f;
  };
  const entriesFor = (focusPath) => {
    const inScope = azurScope(plugin.settings, focusPath);
    const out = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = fmOf(f);
      if (!azurIsEntryFm(fm)) continue;
      out.push({ path: f.path, name: f.basename, category: catOf(fm), type: String(fm.type), fm, summary: "", quote: "" });
    }
    return out;
  };
  // boards of an entry in an excluded folder (the demo) stay in that folder
  const folderFor = (path) => {
    const ex = (Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : []).filter(Boolean).map((p) => String(p).replace(/\/+$/, ""));
    const home = ex.find((p) => path.startsWith(p + "/"));
    return home || azurOutputFolder(plugin.settings, "boardFolder", "Boards");
  };
  async function write(file, name, board) {
    const folder = folderFor(file.path);
    if (!app.vault.getAbstractFileByPath(folder)) { try { await app.vault.createFolder(folder); } catch (e) { /* already there */ } }
    let path = folder + "/" + name + ".canvas";
    for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = folder + "/" + name + " " + i + ".canvas";
    const made = await app.vault.create(path, JSON.stringify(board, null, "\t"));
    await app.workspace.getLeaf("tab").openFile(made);
    new Notice("Made " + made.basename + ". It is an ordinary canvas: change it freely.");
  }
  plugin.addCommand({
    id: "board-from-entry",
    name: "Make a board from this entry's relations",
    callback: async () => {
      try {
        const file = activeEntry();
        if (!file) return;
        const entries = entriesFor(file.path);
        const wheel = azurRelations.helpers.buildWheel(file.path, entries, {
          max: 24, year: plugin.worldYear, resolvePath: (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path,
        });
        if (!wheel.nodes.length) { new Notice(file.basename + " has no relations to draw yet."); return; }
        await write(file, file.basename + " board", relationBoard(wheel));
      } catch (e) { console.error("Lorebook: board failed", e); new Notice("Could not make the board: " + e.message); }
    },
  });
  plugin.addCommand({
    id: "board-from-family",
    name: "Make a board from this entry's family",
    callback: async () => {
      try {
        const file = activeEntry();
        if (!file) return;
        const tree = azurFamily.helpers.computeTree(entriesFor(file.path), file.path, "whole", false, null, {
          year: plugin.worldYear,
          resolvePath: (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path,
        });
        if (tree.empty) { new Notice(file.basename + " has no family recorded yet."); return; }
        await write(file, file.basename + " family board", familyBoard(tree, { name: file.basename }));
      } catch (e) { console.error("Lorebook: family board failed", e); new Notice("Could not make the board: " + e.message); }
    },
  });
}
azurBoardsSetup.helpers = { relationBoard, familyBoard, describeUnions, writeBoard, KIND_COLOUR, KIND_LABEL, hexOf, lookColours, documentColours };
return azurBoardsSetup;
})();

module.exports = {
  azurBoards,
};
