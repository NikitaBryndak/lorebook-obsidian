"use strict";

const { AZUR_TEMPORARY_FACTION, allianceActor, canFormAlliance } = require("./alliances");
const { azurBoards } = require("./boards");
const { CFG } = require("./config");
const { diplomacyHistory } = require("./diplomacy-history");
const { factionRosters, isFactionNode, visibleRoster } = require("./diplomacy-roster");
const { parseDatedImages } = require("./dated-images");
const { azurFamily } = require("./family-tree");
const { azurTieDetails, azurTieFor } = require("./note-text");
const { SYMMETRIC_KEYS, canonicalRelationship, entryRelationshipHistory, periodOverlaps, relationshipId, relationshipPeriodText } = require("./relationship-history");
const { azurRelations } = require("./relations-wheel");
const { azurIsItemCategory } = require("./world-scope");

// Shared data and layout for the world graph, diplomacy view, hover cards and folios.
// When two entries are tied in several ways the line takes the strongest kind.
const KIND_PRIORITY = ["romantic", "family", "friends", "enemies", "deep_hatred", "afraid_of", "respect", "ownership", "complicated"];
// Known categories keep their pigment; anything else takes the next free one.
const CAT_FIXED = { character: "--az-rubric", faction: "--az-lapis", location: "--az-verdigris", species: "--az-murex", item: "--az-ochre", "historical event": "--az-madder", event: "--az-madder", concept: "--az-gold" };
const CAT_CYCLE = ["--az-rubric", "--az-lapis", "--az-verdigris", "--az-murex", "--az-ochre", "--az-madder", "--az-gold"];

// ---------- pure helpers ----------

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined ? [] : [String(v)]);
// "[[Name|alias]] m. 0176" -> "Name"
function targetOf(raw) {
  const m = /\[\[([^\]|#]+)/.exec(String(raw));
  return (m ? m[1] : String(raw)).trim();
}

// What each relation property makes of the entry it points to, as the note that lists it sees it and as the note it
// points to sees it: Shah lists Many-Faced under `mentors`, so Many-Faced is Shah's "mentor" and Shah is Many-Faced's "mentee".
const ROLE = {
  allies: ["ally", "ally"], friends: ["friend", "friend"], rivals: ["rival", "rival"], enemies: ["enemy", "enemy"],
  deep_hatred: ["hates", "hated by"], afraid_of: ["fears", "feared by"], romantic: ["romantic interest in", "romantic interest from"], lovers: ["lover", "lover"],
  family: ["kin", "kin"], parents: ["parent", "child"], children: ["child", "parent"], siblings: ["sibling", "sibling"],
  spouses: ["spouse", "spouse"], partners: ["partner", "partner"],
  mentors: ["mentor", "mentee"], subordinates: ["subordinate", "superior"], respect: ["respects", "respected by"],
  members: ["member of", "has member"], parent_factions: ["part of", "includes"], creators: ["creator", "creation"],
  owners: ["owner", "owns"],
  counterparts: ["counterpart", "counterpart"], complicated: ["complicated bond", "complicated bond"],
  contains: ["includes", "part of"],
};
const roleWord = (key, listedByMe) => { const r = ROLE[key]; return r ? r[listedByMe ? 0 : 1] : String(key).replace(/_/g, " "); };
// the same tie written from the other side is one tie: "children" is "parents" turned round
// the one word a thread carries for a pair of entries
const PAIR_WORD = { parents: "parent–child", mentors: "mentor–mentee", members: "member", parent_factions: "member", creators: "creator–creation", contains: "membership" };
function relationshipDirection(ties, first) {
  const sides = new Set(ties.filter((tie) => !SYMMETRIC_KEYS.has(tie.key)).map((tie) => tie.from === first ? "ab" : "ba"));
  return sides.size === 1 ? sides.values().next().value : "both";
}
function addTie(ed, tie) {
  const t = canonicalRelationship(tie), id = relationshipId(t);
  const have = ed.tieIds.get(id);
  if (have) {
    if (!have.text && t.text) have.text = t.text;
    return have;
  }
  ed.tieIds.set(id, t);
  ed.ties.push(t);
  return t;
}
// ties in order of strength, then name
function sortedTies(edge) {
  return (edge.ties || []).slice().sort((a, b) => KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
// Personal attitudes belong in the card of the character who holds them.
const PERSONAL_ATTITUDES = new Set(["romantic", "afraid_of", "deep_hatred", "respect"]);
function groupCardRelationships(id, neighbors, nameOf) {
  const byRole = new Map(), entriesShown = new Set();
  for (const { to, edge } of neighbors) for (const tie of edge.ties) {
    const outgoing = tie.from === id;
    if (!outgoing && PERSONAL_ATTITUDES.has(tie.key)) continue;
    const role = roleWord(tie.key, outgoing);
    entriesShown.add(to);
    const key = tie.kind + "\u0000" + role;
    if (!byRole.has(key)) byRole.set(key, { kind: tie.kind, role, entries: new Map() });
    byRole.get(key).entries.set(to, nameOf(to));
  }
  const groups = [...byRole.values()]
    .sort((a, b) => KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind) || a.role.localeCompare(b.role))
    .map(({ kind, role, entries }) => ({ kind, role, names: [...entries.values()].sort((a, b) => a.localeCompare(b)) }));
  return { groups, count: entriesShown.size };
}
// the words on a thread: "friend · mentor–mentee"
function threadWords(edge) {
  const out = [];
  for (const t of sortedTies(edge)) { const w = PAIR_WORD[t.key] || roleWord(t.key, true); if (!out.includes(w)) out.push(w); }
  return out;
}
// "Shah is mentored by Many-Faced (m. 0201)": one sentence for one tie
const PHRASE_FIX = { members: "is a member of", contains: "contains" };
function tieSentence(tie, nameOf) {
  const R = azurRelations.helpers;
  const phrase = PHRASE_FIX[tie.key] || (R.PHRASE && R.PHRASE[tie.key]) || (CFG.relations && CFG.relations[tie.key]) || String(tie.key).replace(/_/g, " ");
  const text = String(tie.text || "").replace(/^[\s,;]+|[\s,;]+$/g, "");
  const time = tie.periods?.map(relationshipPeriodText).join(", ");
  const details = [text, time].filter(Boolean).join(", ");
  return nameOf(tie.from) + " " + phrase + " " + nameOf(tie.to) + (details ? " (" + details + ")" : "");
}

// The year of an in-world date: "0234-01-01", "0234", or a date the YAML reader turned into a Date.
function yearOf(v) {
  const x = Array.isArray(v) ? v[0] : v;
  if (x === null || x === undefined || x === "") return null;
  if (x instanceof Date) return Number.isFinite(x.getTime()) ? x.getUTCFullYear() : null;
  const m = /^\s*(\d{3,4})/.exec(String(x));
  return m ? parseInt(m[1], 10) : null;
}
// Ties that carry their own years ("[[Mira]] m. 0201, div. 0209") are only drawn while they last.
const UNION_KEYS = new Set(["spouses", "partners", "lovers"]);

// entries: [{ path, name, category, type, fm }]; resolve(target, sourcePath) -> a path or undefined.
function buildWorldGraph(entries, resolve, { showUnresolved = false } = {}) {
  const km = azurRelations.helpers.KIND_MAP;
  const nodes = new Map();
  for (const e of entries) {
    const fm = e.fm || {}, category = e.category || fm.category || e.type || "";
    const actor = allianceActor(category, fm.faction_type);
    // born / died: the years of `start` and `end`. An event has no life, so it never departs.
    nodes.set(e.path, { id: e.path, name: e.name, category, type: e.type || "", fm, degree: 0, x: 0, y: 0, born: yearOf(fm.start), died: yearOf(fm.end), isEvent: /event/i.test(category),
      actor, temporary: actor === "organization" && String(fm.faction_type ?? "").trim().toLowerCase() === AZUR_TEMPORARY_FACTION.toLowerCase() });
  }
  const raw = new Map();
  const edgeBetween = (from, to) => {
    const [a, b] = from < to ? [from, to] : [to, from];
    const key = a + "\u0000" + b;
    if (!raw.has(key)) raw.set(key, { a, b, kinds: new Set(), keys: new Set(), dirs: new Set(), spans: [], plain: false, ties: [], tieIds: new Map() });
    return raw.get(key);
  };
  for (const e of entries) {
    const source = nodes.get(e.path);
    const details = azurTieDetails(e.fm);
    for (const key of Object.keys(km)) {
      if (key === "owners" && !azurIsItemCategory(source.category)) continue;
      for (const item of flat(e.fm && e.fm[key])) {
        const target = targetOf(item);
        let to = resolve(target, e.path);
        // Only truly missing notes get placeholders. Resolved notes outside the graph stay private.
        if (showUnresolved && !to && target) {
          const link = /\[\[([^#|\]]+)(?:#[^|\]]*)?(?:\|([^\]]*))?\]\]/.exec(item);
          if (link) {
            // Identical missing targets share a node, while distinct qualified paths stay distinct.
            to = "\u0000" + target.replace(/\.md$/i, "").toLowerCase();
            if (!nodes.has(to)) {
              const name = link[2]?.trim() || target.split("/").pop().replace(/\.md$/i, "") || target;
              nodes.set(to, { id: to, name, category: "Unresolved", fm: {}, degree: 0, x: 0, y: 0, born: null, died: null,
                unresolved: target, sourcePath: source.id });
            }
          }
        }
        if (!to || to === e.path || !nodes.has(to)) continue;
        const dest = nodes.get(to);
        if (key === "allies" && !dest.unresolved && !canFormAlliance(source.actor, dest.actor)) continue;
        const ed = edgeBetween(e.path, to);
        ed.kinds.add(km[key]);
        ed.keys.add(key);
        if (key !== "allies" && key !== "siblings") ed.dirs.add(e.path === ed.a ? "ab" : "ba");
        const tie = { from: e.path, to, key: key === "members" && source.actor === "organization" ? "contains" : key, kind: km[key], text: String(item).replace(/!?\[\[[^\]]*\]\]/, "").trim() };
        if (key === "members" && dest.unresolved) tie.unresolvedMember = true;
        if (UNION_KEYS.has(key) && !tie.text) tie.text = azurTieFor(details, item) || "";
        const saved = addTie(ed, tie);
        if (UNION_KEYS.has(key)) {
          const info = azurFamily.helpers.parseMarriageText(tie.text);
          if (info.start !== null || info.end !== null) {
            const span = { s: info.start ?? -Infinity, e: info.end };
            ed.spans.push(span);
            (saved.legacySpans ||= []).push(span);
          }
        } else ed.plain = true;
      }
    }
  }
  for (const { from, to, key, periods } of entryRelationshipHistory(entries, resolve).values()) {
    const ed = edgeBetween(from, to), kind = km[key];
    const tie = addTie(ed, { from, to, key, kind, text: "" });
    tie.periods = periods;
    ed.kinds.add(kind);
    ed.keys.add(key);
    if (!SYMMETRIC_KEYS.has(key)) ed.dirs.add(from === ed.a ? "ab" : "ba");
  }
  const history = diplomacyHistory(entries, nodes, resolve, flat, targetOf);
  for (const record of history.records) {
    const pairs = record.kind === "membership" ? [[record.parties[0], record.parties[1]]] : record.kind === "transfer" ? [] : record.parties.flatMap((a, i) => record.parties.slice(i + 1).filter((b) => canFormAlliance(a.actor, b.actor)).map((b) => [a, b]));
    for (const [first, second] of pairs) {
      const ed = edgeBetween(first.id, second.id);
      const key = record.kind === "membership" ? "members" : "allies", kind = km[key];
      const ties = ed.ties.filter((tie) => key === "allies" ? tie.key === key :
        (tie.key === "members" && tie.from === first.id && tie.to === second.id) ||
        (tie.key === "contains" && tie.from === second.id && tie.to === first.id));
      if (!ties.length) {
        const tie = { from: first.id, to: second.id, key, kind, text: "" };
        ties.push(tie);
        ed.ties.push(tie);
        if (key === "members") ed.dirs.add(first.id === ed.a ? "ab" : "ba");
      }
      const span = {
        s: record.startYear, e: record.endYear,
        startOrdinal: record.startOrdinal, endOrdinal: record.effectiveEndOrdinal ?? record.endOrdinal,
      };
      for (const tie of ties) {
        tie.historySpans ||= [];
        if (span.startOrdinal <= (span.endOrdinal ?? Infinity)) tie.historySpans.push(span);
      }
      ed.kinds.add(kind); ed.keys.add(key);
    }
  }
  const edges = [];
  for (const ed of raw.values()) {
    const kind = KIND_PRIORITY.find((k) => ed.kinds.has(k)) || Array.from(ed.kinds)[0];
    const dir = ed.ties.some((tie) => tie.periods || tie.key === "romantic") ? relationshipDirection(ed.ties, ed.a)
      : ed.dirs.size === 1 ? ed.dirs.values().next().value : "both";
    edges.push({ id: ed.a + "\u0000" + ed.b, a: ed.a, b: ed.b, kind, kinds: Array.from(ed.kinds), keys: Array.from(ed.keys), dir, spans: ed.spans, open: ed.plain || !ed.spans.length, ties: ed.ties });
    nodes.get(ed.a).degree++;
    nodes.get(ed.b).degree++;
  }
  edges.sort((x, y) => (x.id < y.id ? -1 : 1));
  const adj = new Map();
  for (const id of nodes.keys()) adj.set(id, []);
  for (const e of edges) { adj.get(e.a).push({ to: e.b, edge: e }); adj.get(e.b).push({ to: e.a, edge: e }); }
  return { nodes, edges, adj, diplomacyHistory: history.byNode };
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}
const radiusOf = (n) => 15 + Math.min(12, n.degree * 1.5); // half the side of a medallion

// Each category gets a place on a ring.
function categoryCentres(graph) {
  const cats = Array.from(new Set(Array.from(graph.nodes.values()).map((n) => n.category))).sort();
  const R = 120 + cats.length * 50;
  return new Map(cats.map((c, i) => [c, { x: R * Math.cos((2 * Math.PI * i) / cats.length - Math.PI / 2), y: R * Math.sin((2 * Math.PI * i) / cats.length - Math.PI / 2) }]));
}
// Starting places: the entries of a category sit scattered around its place.
function seedPositions(graph) {
  const centre = categoryCentres(graph);
  const counts = new Map();
  for (const n of graph.nodes.values()) counts.set(n.category, (counts.get(n.category) || 0) + 1);
  for (const n of graph.nodes.values()) {
    if (n.fixed) continue;
    const c = centre.get(n.category), a = hash(n.id) * 2 * Math.PI;
    const spread = Math.max(110, Math.sqrt(counts.get(n.category)) * 30);
    const r = 30 + Math.sqrt(hash(n.id + "r")) * spread;
    n.x = c.x + r * Math.cos(a);
    n.y = c.y + r * Math.sin(a);
  }
  return centre;
}

// A Fruchterman-Reingold layout with a pull towards each category's place. Deterministic. Pinned nodes stay put.
function forceLayout(graph, opts) {
  opts = opts || {};
  const list = Array.from(graph.nodes.values());
  const n = list.length;
  if (!n) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const centre = opts.centre || categoryCentres(graph);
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
        const d = Math.sqrt(d2), need = radiusOf(a) + radiusOf(b) + 22;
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
  return bounds(list);
}
function bounds(list) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of list) { const r = radiusOf(n) + 14; minX = Math.min(minX, n.x - r); minY = Math.min(minY, n.y - r); maxX = Math.max(maxX, n.x + r); maxY = Math.max(maxY, n.y + r + 14); }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

// Breadth first: the shortest chain of relations between two entries. kinds (a Set) limits the lines it may use.
function shortestPath(graph, from, to, kinds, hideFactions = false) {
  if (!graph.nodes.has(from) || !graph.nodes.has(to) || graph.nodes.get(from).unresolved || graph.nodes.get(to).unresolved) return null;
  if (from === to) return { nodes: [from], edges: [] };
  const prev = new Map([[from, null]]);
  const queue = [from];
  for (let h = 0; h < queue.length; h++) {
    const cur = queue[h];
    for (const { to: nx, edge } of graph.adj.get(cur)) {
      if (graph.nodes.get(nx).unresolved) continue;
      if (kinds && !edge.kinds.some((k) => kinds.has(k))) continue;
      if (prev.has(nx) || (hideFactions && graph.nodes.get(nx).actor === "organization")) continue;
      prev.set(nx, { from: cur, edge });
      if (nx === to) {
        const nodes = [to], edges = [];
        for (let at = to; prev.get(at); at = prev.get(at).from) { edges.unshift(prev.get(at).edge); nodes.unshift(prev.get(at).from); }
        return { nodes, edges };
      }
      queue.push(nx);
    }
  }
  return null;
}

// Where an entry stands in a window of years (from, to; one year when `to` is left out): "before" when it starts
// after the window (not shown), "gone" when its end came before the window (shown faded), otherwise "here".
// Entries without a start date are always here; an event never departs.
function presence(node, from, to) {
  if (from === null || from === undefined) return "here";
  if (to === null || to === undefined) to = from;
  if (node.born !== null && node.born !== undefined && node.born > to) return "before";
  if (!node.isEvent && node.died !== null && node.died !== undefined && node.died < from) return "gone";
  return "here";
}
// A tie that carries years is drawn while it lasts anywhere inside the window; every other tie is always there.
function tieActive(edge, from, to) {
  if (edge.ties?.some((tie) => tie.periods || tie.historySpans || tie.legacySpans)) return edge.ties.some((tie) => tieInRange(tie, from, to));
  if (from === null || from === undefined || edge.open || !edge.spans || !edge.spans.length) return true;
  if (to === null || to === undefined) to = from;
  return edge.spans.some((s) => s.s <= to && (s.e === null || s.e >= from));
}
function tieInRange(tie, from, to) {
  if (tie.periods) return tie.periods.some((period) => periodOverlaps(period, from, to));
  const spans = tie.historySpans || tie.legacySpans;
  if (!spans) return true;
  if (from == null) return spans.length > 0;
  return spans.some((s) => s.s <= (to ?? from) && (s.e === null || s.e >= from));
}
// The first and last year that anything in the world is dated, or null when nothing is.
function yearSpan(graph) {
  let min = Infinity, max = -Infinity;
  const take = (y) => { if (y !== null && y !== undefined && Number.isFinite(y)) { if (y < min) min = y; if (y > max) max = y; } };
  for (const n of graph.nodes.values()) { take(n.born); take(n.died); }
  for (const n of graph.nodes.values()) {
    const people = [n, ...(n.roster?.members || []).map((entry) => entry.node), ...(n.roster?.allies || []).map((entry) => entry.node),
      ...(n.roster?.indirect || []).map((entry) => entry.node)];
    for (const person of people) for (const image of parseDatedImages(person.fm?.dated_images)) { take(image.from); take(image.to); }
  }
  for (const e of graph.edges) {
    for (const s of e.spans || []) { take(s.s); take(s.e); }
    for (const tie of e.ties || []) for (const period of tie.periods || []) { take(period.from); take(period.to); }
  }
  for (const records of (graph.diplomacyHistory || new Map()).values()) for (const record of records) { take(record.startYear); take(record.endYear); }
  return Number.isFinite(min) ? { min, max } : null;
}
// "aged 23", "23 years old", "ended 0210" for the dossier in a given year; empty for an event or an undated entry.
function ageText(node, year) {
  if (year === null || year === undefined || node.isEvent || node.born === null || node.born === undefined) return "";
  if (presence(node, year) === "gone") return "ended " + String(node.died).padStart(4, "0");
  const n = year - node.born;
  if (n === 0) return "new this year";
  return /^character$/i.test(node.category) ? "aged " + n : n + (n === 1 ? " year old" : " years old");
}

// What is shown: hidden categories and kinds, a name search, whether entries without a relation appear, and
// (with `year`) the world in that year: entries not yet begun and ties not yet made or already ended are left out.
function filterGraph(graph, f) {
  f = f || {};
  const q = String(f.query || "").trim().toLowerCase();
  const hideCat = f.hiddenCategories || new Set(), hideKind = f.hiddenKinds || new Set();
  const hidden = (node) => hideCat.has(node.category) || (f.hideFactions && node.actor === "organization");
  const year = f.year === undefined ? null : f.year, yearTo = f.yearTo === undefined || f.yearTo === null ? year : f.yearTo;
  const nodes = new Set(), edges = [], gone = new Set();
  for (const e of graph.edges) {
    const a = graph.nodes.get(e.a), b = graph.nodes.get(e.b);
    if (hidden(a) || hidden(b)) continue;
    if (year !== null && (presence(a, year, yearTo) === "before" || presence(b, year, yearTo) === "before" || !tieActive(e, year, yearTo))) continue;
    const inRange = e.ties.filter((t) => !hideKind.has(t.kind) && tieInRange(t, year, yearTo));
    const hasSpecificFamily = inRange.some((tie) => tie.kind === "family" && tie.key !== "family");
    const active = inRange.filter((tie) => !hasSpecificFamily || tie.key !== "family").map((tie) => {
      if (!tie.periods || year === null) return tie;
      const periods = tie.periods.filter((period) => periodOverlaps(period, year, yearTo));
      return periods.length === tie.periods.length ? tie : { ...tie, periods };
    });
    if (!active.length) continue;
    const kinds = KIND_PRIORITY.filter((k) => active.some((t) => t.kind === k));
    const kind = kinds[0] || active[0].kind;
    const identical = active.length === e.ties.length && active.every((tie, i) => tie === e.ties[i]);
    const edge = identical ? e : { ...e, ties: active, kinds, kind, keys: [...new Set(active.map((t) => t.key))], dir: relationshipDirection(active, e.a) };
    edges.push(edge);
    nodes.add(e.a); nodes.add(e.b);
  }
  for (const n of graph.nodes.values()) {
    if (n.unresolved || (!f.everyone && !n.roster)) continue;
    if (hidden(n) || presence(n, year, yearTo) === "before") continue;
    if (f.everyone || rosterInRange(n.roster, year, yearTo).some((column) => column.entries.length)) nodes.add(n.id);
  }
  if (year !== null) for (const id of nodes) if (presence(graph.nodes.get(id), year, yearTo) === "gone") gone.add(id);
  const match = new Set();
  if (q) for (const id of nodes) if (graph.nodes.get(id).name.toLowerCase().includes(q)) match.add(id);
  return { nodes, edges, match, gone };
}

function catColourVar(category, known) {
  const c = String(category || "").toLowerCase();
  if (CAT_FIXED[c]) return CAT_FIXED[c];
  const list = known || [];
  const i = Math.max(0, list.indexOf(category));
  return CAT_CYCLE[i % CAT_CYCLE.length];
}

// ---------- the diplomacy web: how the factions stand to each other ----------
// The world graph cut down to organizations and to the ties that say how groups stand to each other. A tie is kept
// by the property that wrote it, not by its colour: `allies` and `friends` share a colour, and `members` of a
// character is membership, not diplomacy. Between two factions `members` lists the parts of a body and
// `parent_factions` its parent, which is one fact written from either side, so both become a single `contains` tie
// that runs from the parent to the part.
const DIPLOMACY_KEYS = ["allies", "friends", "respect", "rivals", "enemies", "deep_hatred", "afraid_of", "complicated", "parent_factions", "members", "contains"];
// the order the words of a thread come in, and the short word each tie puts on its thread (read from the tie's own
// end towards the arrowhead: "A fears B", "A is parent of B")
const DIP_ORDER = ["allies", "friends", "respect", "rivals", "enemies", "deep_hatred", "afraid_of", "complicated", "contains"];
const DIP_WORD = { allies: "allied", friends: "friends", respect: "respects", rivals: "rival", enemies: "enemy", deep_hatred: "hates", afraid_of: "fears", complicated: "complicated", contains: "parent of" };
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const tieId = (t) => (SYMMETRIC_KEYS.has(t.key) ? t.key + "|" + [t.from, t.to].sort().join("|") : t.key + "|" + t.from + "|" + t.to);

// The diplomatic ties of one edge, turned into `contains` where they are about a parent body, without twins, in a fixed order.
function diplomacyTies(edge) {
  const seen = new Map();
  for (const t of edge.ties || []) {
    if (!DIPLOMACY_KEYS.includes(t.key)) continue;
    let x = { ...t };
    if (t.key === "parent_factions") x = { from: t.to, to: t.from, key: "contains", kind: t.kind, text: t.text };
    else if (t.key === "members") x.key = "contains";
    if (SYMMETRIC_KEYS.has(x.key) && x.from > x.to) x = { ...x, from: x.to, to: x.from };   // no side to a symmetric tie
    const id = tieId(x), have = seen.get(id);
    if (have) { if (!have.text && x.text) have.text = x.text; } else seen.set(id, x);
  }
  return Array.from(seen.values()).sort((p, q) => DIP_ORDER.indexOf(p.key) - DIP_ORDER.indexOf(q.key) || cmpStr(p.from, q.from) || cmpStr(p.to, q.to));
}
// The short words on a thread of the diplomacy web: ["allied", "parent of"]
function diplomacyWords(edge) {
  const out = [];
  for (const t of edge.ties || []) { const w = t.key === "contains" && t.unresolvedMember ? "has member" : DIP_WORD[t.key]; if (w && !out.includes(w)) out.push(w); }
  return out;
}
function rosterInRange(roster, from, to, current) {
  return visibleRoster(roster, (node) => presence(node, from, to) === "here", from, to, current);
}

// The graph of organizations and their unresolved links. Only diplomatic ties appear. A faction with no diplomatic tie
// stays in `nodes` with degree 0. Its roster can still make it visible without "Show everyone". The nodes are
// copies, so the world graph keeps its own degrees and places. An edge
// takes the strongest colour kind of its ties (the order of KIND_PRIORITY) and an arrowhead when its directed ties
// all run one way; a mutual or symmetric tie (allied, rival) has none. Edges are sorted by id, ties by kind then by name,
// so the same notes always give the same graph.
function diplomacyFilter(graph) {
  const nodes = new Map();
  const rosters = factionRosters(graph);
  for (const n of graph.nodes.values()) if (isFactionNode(n)) nodes.set(n.id, { ...n, degree: 0, roster: rosters.get(n.id) });
  const edges = [];
  for (const e of graph.edges) {
    const a = graph.nodes.get(e.a), b = graph.nodes.get(e.b);
    if ((!isFactionNode(a) && !a.unresolved) || (!isFactionNode(b) && !b.unresolved)) continue;
    // Missing entries listed as members remain in the roster until their type is known.
    const ties = diplomacyTies({ ...e, ties: e.ties.filter((tie) => !tie.unresolvedMember) });
    if (!ties.length) continue;
    if (a.unresolved && !nodes.has(a.id)) nodes.set(a.id, { ...a, degree: 0 });
    if (b.unresolved && !nodes.has(b.id)) nodes.set(b.id, { ...b, degree: 0 });
    const kinds = KIND_PRIORITY.filter((k) => ties.some((t) => t.kind === k));
    const keys = [];
    for (const t of ties) if (!keys.includes(t.key)) keys.push(t.key);
    const sides = new Set(ties.filter((t) => !SYMMETRIC_KEYS.has(t.key)).map((t) => (t.from === e.a ? "ab" : "ba")));
    edges.push({ id: e.id, a: e.a, b: e.b, kind: kinds[0] || ties[0].kind, kinds, keys, dir: sides.size === 1 ? Array.from(sides)[0] : "both", spans: e.spans, open: e.open, ties });
    nodes.get(e.a).degree++;
    nodes.get(e.b).degree++;
  }
  edges.sort((x, y) => cmpStr(x.id, y.id));
  const adj = new Map();
  for (const id of nodes.keys()) adj.set(id, []);
  for (const e of edges) { adj.get(e.a).push({ to: e.b, edge: e }); adj.get(e.b).push({ to: e.a, edge: e }); }
  return { nodes, edges, adj, diplomacyHistory: graph.diplomacyHistory };
}

// A canvas from a chain of entries: the cards left to right, a labelled thread between each pair.
function pathBoard(graph, path, opts) {
  opts = opts || {};
  const id = opts.id || (() => { let n = 0; return () => { n++; return (n.toString(16).padStart(4, "0") + Math.random().toString(16).slice(2) + "0000000000000000").slice(0, 16); }; })();
  const colour = azurBoards.helpers.KIND_COLOUR;
  const nodes = [], edges = [], ids = [];
  const W = 300, H = 200, GAP = 140;
  path.nodes.forEach((p, i) => {
    const nid = id();
    ids.push(nid);
    nodes.push({ id: nid, type: "file", file: p, x: i * (W + GAP), y: 0, width: W, height: H });
  });
  path.edges.forEach((e, i) => {
    const forward = graph.nodes.get(path.nodes[i]).id === e.a;
    const edge = { id: id(), fromNode: ids[i], fromSide: "right", toNode: ids[i + 1], toSide: "left", color: colour[e.kind], label: e.keys[0].replace(/_/g, " "), toEnd: e.dir === "both" ? "arrow" : "none" };
    if (e.dir === "both") edge.fromEnd = "arrow";
    else if (e.dir === "ab" && !forward) { edge.fromEnd = "arrow"; edge.toEnd = "none"; }
    else if (e.dir === "ba" && forward) { edge.fromEnd = "arrow"; edge.toEnd = "none"; }
    else edge.toEnd = "arrow";
    edges.push(edge);
  });
  const a = graph.nodes.get(path.nodes[0]), b = graph.nodes.get(path.nodes[path.nodes.length - 1]);
  nodes.push({
    id: id(), type: "text", x: 0, y: -240, width: 460, height: 170,
    text: "# " + a.name + " to " + b.name + "\n> [!evidence] Chain of relations\n> " + (path.edges.length === 1 ? "One step" : path.edges.length + " steps") + " between them, found in the world graph.\n\n#confirmed",
  });
  return { nodes, edges };
}

module.exports = {
  DIPLOMACY_KEYS,
  KIND_PRIORITY,
  ageText,
  bounds,
  buildWorldGraph,
  catColourVar,
  categoryCentres,
  diplomacyFilter,
  diplomacyWords,
  filterGraph,
  flat,
  forceLayout,
  groupCardRelationships,
  hash,
  pathBoard,
  presence,
  radiusOf,
  roleWord,
  rosterInRange,
  seedPositions,
  shortestPath,
  sortedTies,
  targetOf,
  threadWords,
  tieActive,
  tieSentence,
  yearOf,
  yearSpan,
};
