"use strict";

const { azurLoreDate, LORE_DATE_FORMAT, LORE_DATE_TOKEN, loreDateEnd, loreDateValue, loreDateValueText, loreRangeEnd, loreRangeStart } = require("./calendar");
const { spanOverlaps } = require("./diplomacy-roster");
const { azurBroadcastFocus, azurFocusLink, azurLinkedFocus, azurMotionOn } = require("./focus-link");
const { isCharacterCategory } = require("./shared-focus");
const { RELATIONSHIP_PERIODS, CHARACTER_RELATIONSHIPS, characterCategory, entryRelationshipHistory, membershipLinks, periodOverlaps, relationshipId, relationshipPeriodText } = require("./relationship-history");
const { azurTieBond, azurTieDetails, azurTieFor, azurTieNorm, azurTieSplit, azurTieStrings, azurTieYaml, spouseDates } = require("./note-text");
const { azurHiddenLink, azurPathVisible } = require("./privacy-model");
const { azurDateFilterValue, azurEntryAsOf, azurFoldViewHeader, azurIsTouch, azurPinch } = require("./view-controls");
const { azurOutputFolder, azurScope } = require("./world-scope");

const azurFamily = (function () {
"use strict";
// Lorebook Family: classic family tree (SVG) for the active character entry.
// Pure helpers are exported for tests; obsidian is required lazily inside functions.

const VIEW_TYPE = "azur-family";
const ENTRY_TYPES = ["encyclopedia", "location"];
const UNION_KEYS = ["spouses", "partners", "lovers"];
const REL_KEYS = ["parents", "children", ...UNION_KEYS, "family"];
const ELL = "…";
// the four mode buttons, in the family and in the other tree kinds
const MODE_WORDS = {
  family: { lineage: "Lineage", ancestors: "Ancestors", descendants: "Descendants", whole: "Whole family" },
  kind: { lineage: "Line", ancestors: "Above", descendants: "Below", whole: "Whole tree" },
};

// ---------- pure helpers ----------
function flat(v) {
  if (v === null || v === undefined || v === "") return [];
  return Array.isArray(v) ? v.reduce((a, x) => a.concat(flat(x)), []) : [String(v)];
}
// "[[Folder/Note#Head|Alias]]" -> "Folder/Note"
function linkTarget(raw) {
  const t = String(raw === null || raw === undefined ? "" : raw).trim(), wiki = /^!?\[\[([^\]]*)\]\]/.exec(t);
  const s = wiki ? wiki[1] : t.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
  return s.split("|")[0].split("#")[0].trim();
}
const linkName = (raw) => linkTarget(raw).split("/").pop().replace(/\.md$/i, "").trim();
function makeDebounce(fn, ms) {
  let t = null;
  const f = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
  f.cancel = () => { clearTimeout(t); t = null; };
  return f;
}
function dateKey(value, end = false) {
  const date = azurLoreDate(value);
  if (date) return end ? loreDateEnd(date) : date.ordinal;
  // Older trees also accepted month-only dates and unpadded month or day.
  const raw = Array.isArray(value) ? value[0] : value;
  const legacy = /^(\d{3,4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(String(raw ?? "").trim());
  if (!legacy || Number(legacy[2]) < 1 || Number(legacy[2]) > 12 || Number(legacy[3]) > 31) return null;
  return Number(legacy[1]) * 10000 + Number(legacy[2]) * 100 + Number(legacy[3] ?? (end ? 31 : 0));
}
const yearOf = (v) => { const k = dateKey(v); return k === null ? null : Math.floor(k / 10000); };
function deceasedInYear(fm, year) {
  const death = dateKey(fm.end, true);
  if (year !== null) return death !== null && death <= loreRangeEnd(year);
  return death !== null || /^dead$/i.test(String(flat(fm.status)[0] || "").trim());
}
function dateLabel(fm, kind, detailed = false) {
  const label = (value) => (detailed && loreDateValueText(value)) || yearOf(value);
  const b = label(fm?.start), d = label(fm?.end);
  // outside the family a card may be a group: "912 to 990", not "b. 912"
  if (isKindTree(kind)) return b !== null && d !== null ? b + " to " + d : b !== null ? "from " + b : d !== null ? "until " + d : "";
  return [b !== null ? "b. " + b : "", d !== null ? "d. " + d : ""].filter(Boolean).join("  ");
}
// Greedy word wrap for the card name; the last line is truncated with an ellipsis.
function wrapName(name, max, maxLines) {
  const lines = [];
  for (const w of String(name || "").trim().split(/\s+/).filter(Boolean)) {
    if (lines.length && (lines[lines.length - 1] + " " + w).length <= max) lines[lines.length - 1] += " " + w;
    else lines.push(w);
  }
  const out = lines.slice(0, maxLines);
  if (lines.length > maxLines) out[maxLines - 1] += ELL;
  const fit = out.map((l) => (l.length > max ? l.slice(0, max - 1) + ELL : l));
  return fit.length ? fit : [""];
}
const birthOf = (graph, p) => dateKey(graph.nodes.get(p).fm.start);
function cmpPeople(graph, a, b) {
  const ka = birthOf(graph, a), kb = birthOf(graph, b);
  if (ka !== kb) return ka === null ? 1 : kb === null ? -1 : ka - kb;
  return graph.nodes.get(a).name.localeCompare(graph.nodes.get(b).name) || (a < b ? -1 : a > b ? 1 : 0);
}
const sortedPaths = (graph, it) => Array.from(it).sort((a, b) => cmpPeople(graph, a, b));
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

// A list item may carry free text after its link: "[[Kazimir Orlin]] m. 0192".
function splitItem(raw) {
  const s = String(raw === null || raw === undefined ? "" : raw), m = /!?\[\[[^\]]*\]\]/.exec(s);
  if (!m) return { link: s, text: "" };
  return { link: m[0], text: s.slice(m.index + m[0].length).trim() };
}
// Dates of a marriage written after the link. A year or a full date after "m." or on its own
// is the start; a second year, or one after "div.", "d.", "end", "ended" or "until", is the end. The word
// "div" or "divorced" says the marriage ended by divorce.
function parseMarriageText(text) {
  const out = { start: null, end: null, startKey: null, endKey: null, divorced: false };
  const re = new RegExp(String.raw`(\bdivorced\b|\bdiv\b\.?|\bended\b|\bend\b|\buntil\b|\bd\.|\bm\.|\bmarried\b)|(?<!\d)(${LORE_DATE_TOKEN})(?!\d)`, "gi");
  let mode = null, m;
  const s = String(text === null || text === undefined ? "" : text);
  while ((m = re.exec(s))) {
    if (m[1]) {
      const w = m[1].toLowerCase();
      if (w[0] === "m") mode = "start";
      else { if (w.indexOf("div") === 0) out.divorced = true; mode = "end"; }
      continue;
    }
    const date = azurLoreDate(m[2]);
    if (!date || (m[2].length < 3 && mode === null)) continue;
    if (mode === "end" || (out.startKey !== null && out.endKey === null)) {
      if (out.endKey === null) { out.end = date.year; out.endKey = loreDateEnd(date); }
    } else if (out.startKey === null) { out.start = date.year; out.startKey = date.ordinal; }
    mode = null;
  }
  return out;
}
// A word after a parent or child link says the tie is not by birth: "[[Mira]] adopted", "step" or "foster".
const parseBond = azurTieBond;
const BOND_WORDS = {
  adopted: { parent: "adoptive parent", child: "adopted child" },
  step: { parent: "stepparent", child: "stepchild" },
  foster: { parent: "foster parent", child: "foster child" },
};
// How a parent is tied to a child: "adopted", "step", "foster", or null for birth.
const bondOf = (graph, parent, child) => (graph.bonds && graph.bonds.get(parent + "|" + child)) || null;
const pairKey = (a, b) => (a < b ? a + "|" + b : b + "|" + a);
const unionOf = (graph, a, b) => (graph.unions && graph.unions.get(pairKey(a, b))) || null;
function roman(n) {
  let s = "";
  for (const [v, r] of [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]]) while (n >= v) { s += r; n -= v; }
  return s;
}

// ---------- tree kinds ----------
// The same drawing engine shows other hierarchies. A kind is data: { id, label, upKeys, downKeys, upWord, downWord }.
// A property in `upKeys` lists the SUPERIORS of the entry that holds it (the target sits above the entry); one in
// `downKeys` lists its SUBORDINATES (the target sits below). `upWord` is what a subordinate does towards its
// superior ("reports to"), `downWord` what a superior does ("commands"); both are used in tooltips and the legend.
// Each listed link becomes a synthetic parent -> child edge, symmetric like the family graph: once one note names
// another the edge exists from both sides. The `family` kind has no keys of its own; it is the family graph.
// `members` keeps its meaning in the vault whatever list it is in: on a Faction it names the faction's people
// (below it), on any other entry it names the groups the entry belongs to (above it).
const TREE_KINDS = [
  { id: "family", label: "Family tree", upKeys: [], downKeys: [], upWord: "child of", downWord: "parent of" },
  { id: "command", label: "Chain of command", upKeys: [], downKeys: ["subordinates"], upWord: "reports to", downWord: "commands" },
  { id: "membership", label: "Membership", upKeys: ["members", "parent_factions"], downKeys: [], upWord: "belongs to", downWord: "contains" },
  { id: "mentorship", label: "Mentorship", upKeys: ["mentors"], downKeys: [], upWord: "taught by", downWord: "teaches" },
];
const isKindTree = (kind) => !!kind && kind.id !== "family";
const capFirst = (s) => String(s === null || s === undefined ? "" : s).replace(/^./, (c) => c.toUpperCase());
// The kinds on offer: the built-in ones, then `settings.treeKinds` merged over them by id (a custom id adds a kind).
// A custom entry may leave any field out; the family kind can only be renamed.
function treeKinds(settings) {
  const out = TREE_KINDS.map((k) => Object.assign({}, k, { upKeys: k.upKeys.slice(), downKeys: k.downKeys.slice() }));
  const custom = settings && Array.isArray(settings.treeKinds) ? settings.treeKinds : [];
  const word = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const keys = (v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((x) => String(x).trim()).filter(Boolean);
  for (const c of custom) {
    if (!c || typeof c !== "object") continue;
    const id = String(c.id === undefined || c.id === null ? "" : c.id).trim().toLowerCase();
    if (!id) continue;
    let k = out.find((x) => x.id === id);
    if (!k) { k = { id, label: id, upKeys: [], downKeys: [], upWord: "reports to", downWord: "commands" }; out.push(k); }
    if (word(c.label)) k.label = word(c.label);
    if (word(c.upWord)) k.upWord = word(c.upWord);
    if (word(c.downWord)) k.downWord = word(c.downWord);
    if (id === "family") continue;
    if (c.upKeys !== undefined) k.upKeys = keys(c.upKeys);
    if (c.downKeys !== undefined) k.downKeys = keys(c.downKeys);
  }
  return out.filter((k) => k.id === "family" || k.upKeys.length || k.downKeys.length);
}
const treeKindById = (settings, id) => { const all = treeKinds(settings); return all.find((k) => k.id === String(id || "").trim().toLowerCase()) || all[0]; };

// entries: [{path, name, category, fm}] -> {nodes: Map path -> node, unions: Map, unresolved: [{path,key,name}]}
// `spouses` and `partners` both make a union (stored in node.spouses, so generations and ordering treat them alike);
// graph.unions tells them apart and keeps the dates from the free text.
// With a `kind` other than family (see treeKinds) the edges come from that kind's properties instead, there are no
// unions, and the graph carries `kind`; without one, nothing differs from the family graph.
function buildFamilyGraph(entries, kind, { year = null, resolvePath } = {}) {
  const nodes = new Map(), byPath = new Map(), byName = new Map(), unresolved = [], unions = new Map(), bonds = new Map();
  const asKind = isKindTree(kind) ? kind : null;
  const future = new Set();
  const setBond = (parent, child, text) => { const k = parseBond(text); if (k && !bonds.has(parent + "|" + child)) bonds.set(parent + "|" + child, k); };
  const mk =(path, name, category, fm, missing) => {
    const n = { path, name, category: category || "", fm: fm || {}, parents: new Set(), children: new Set(), spouses: new Set(), kin: new Set(), listed: new Map() };
    if (missing) n.missing = true;
    return n;
  };
  for (const e of entries || []) {
    byPath.set(e.path.replace(/\.md$/i, "").toLowerCase(), e.path);
    if (!byName.has(String(e.name || "").toLowerCase())) byName.set(String(e.name || "").toLowerCase(), e.path);
    if (!azurEntryAsOf(e.fm, year)) future.add(e.path);
    else nodes.set(e.path, mk(e.path, e.name, e.category, e.fm));
  }
  const resolve = (raw) => byPath.get(linkTarget(raw).replace(/\.md$/i, "").toLowerCase()) || byName.get(linkName(raw).toLowerCase()) || null;
  const history = entryRelationshipHistory(asKind ? entries || [] : (entries || []).filter((entry) => characterCategory(entry.category || entry.fm?.category)), (target, source) =>
    resolvePath ? resolvePath(target, source) : byPath.get(target.replace(/\.md$/i, "").toLowerCase()) || byName.get(target.toLowerCase()));
  const hasHistory = (from, to, key) => history.has(relationshipId({ from, to, key }));
  const addUnion = (a, b, kind, text) => {
    a.spouses.add(b.path); b.spouses.add(a.path);
    if (!a.listed.has(b.path)) a.listed.set(b.path, a.listed.size);
    const key = pairKey(a.path, b.path), info = parseMarriageText(text);
    let u = unions.get(key);
    if (!u) { u = { a: a.path < b.path ? a.path : b.path, b: a.path < b.path ? b.path : a.path, kind, start: null, end: null, startKey: null, endKey: null, divorced: false }; unions.set(key, u); }
    if (kind === "marriage") u.kind = "marriage";
    else if (kind === "partner" && u.kind === "lover") u.kind = "partner";
    if (u.startKey === null && info.startKey !== null) { u.start = info.start; u.startKey = info.startKey; }
    if (u.endKey === null && info.endKey !== null) { u.end = info.end; u.endKey = info.endKey; }
    if (info.divorced || (kind === "marriage" && spouseDates(text).divorced)) u.divorced = true;
  };
  const link = {
    parents: (a, b, t) => { a.parents.add(b.path); b.children.add(a.path); setBond(b.path, a.path, t); },
    children: (a, b, t) => { a.children.add(b.path); b.parents.add(a.path); setBond(a.path, b.path, t); },
    spouses: (a, b, t) => addUnion(a, b, "marriage", t),
    partners: (a, b, t) => addUnion(a, b, "partner", t),
    lovers: (a, b, t) => addUnion(a, b, "lover", t),
    family: (a, b) => { a.kin.add(b.path); b.kin.add(a.path); },
  };
  // A name that has no note yet still appears in the tree, as a "missing" card, so
  // the family stays whole. It is also listed under the notes on the data.
  const ghosts = new Map();
  const ghostFor = (name) => {
    const id = "?missing:" + name.toLowerCase();
    if (!ghosts.has(id)) ghosts.set(id, mk(id, name, "", {}, true));
    return ghosts.get(id);
  };
  const kindLinks = (n) => {
    const faction = /^(faction|house)$/i.test(String(n.category || "").trim());
    for (const [keys, side] of [[asKind.upKeys, "up"], [asKind.downKeys, "down"]]) for (const key of keys) {
      const dir = key === "members" ? (faction ? "down" : "up") : side;
      for (const raw of flat(key === "members" ? membershipLinks(n.fm, n.category) : n.fm[key])) {
        const it = splitItem(raw), name = linkName(it.link), p = name ? resolve(it.link) : null;
        let other = null;
        if (name && !p) {
          if (azurHiddenLink(it.link, n.path)) continue;
          unresolved.push({ path: n.path, key, name });
          other = ghostFor(name);
        } else if (p && p !== n.path) other = nodes.get(p);
        if (!other || hasHistory(n.path, other.path, key)) continue;
        const [above, below] = dir === "up" ? [other, n] : [n, other];
        above.children.add(below.path); below.parents.add(above.path);
      }
    }
  };
  const legacyUnions = new Map();
  const legacyLink = (key, a, b, text) => {
    if (year === null || !UNION_KEYS.includes(key)) { link[key](a, b, text); return; }
    const id = relationshipId({ from: a.path, to: b.path, key }), dates = parseMarriageText(text);
    if (!legacyUnions.has(id)) legacyUnions.set(id, []);
    legacyUnions.get(id).push({ key, a, b, text, dates });
  };
  for (const n of Array.from(nodes.values())) {
    if (asKind) { kindLinks(n); continue; }
    // what the note says about each tie: words after the link (older notes) or its tie_details list
    const said = azurTieDetails(n.fm);
    for (const key of REL_KEYS) for (const raw of flat(n.fm[key])) {
      const it = splitItem(raw), name = linkName(it.link), p = name ? resolve(it.link) : null;
      const text = it.text || azurTieFor(said, it.link);
      if (name && !p && azurHiddenLink(it.link, n.path)) continue;
      if (name && !p) {
        if (year !== null && UNION_KEYS.includes(key)) {
          const { startKey, endKey } = parseMarriageText(text);
          if (loreRangeEnd(year) < (startKey ?? -Infinity) || loreRangeStart(year) > (endKey ?? Infinity)) continue;
        }
        unresolved.push({ path: n.path, key, name });
        legacyLink(key, n, ghostFor(name), text);
      } else if (p && p !== n.path && nodes.has(p) && !hasHistory(n.path, p, key)) legacyLink(key, n, nodes.get(p), text);
    }
  }
  for (const records of legacyUnions.values()) {
    // Merge the dates on both notes before filtering so a reciprocal link cannot reopen a union.
    const startOrdinal = records.find(({ dates }) => dates.startKey !== null)?.dates.startKey ?? -Infinity;
    const endOrdinal = records.find(({ dates }) => dates.endKey !== null)?.dates.endKey ?? Infinity;
    if (spanOverlaps({ startOrdinal, endOrdinal }, year)) for (const item of records) link[item.key](item.a, item.b, item.text);
  }
  for (const { from, to, key, periods } of history.values()) {
    const active = periods.filter((period) => periodOverlaps(period, year));
    if (!active.length) continue;
    const first = nodes.get(from), second = nodes.get(to);
    if (!first || !second) continue;
    if (asKind) {
      const inverse = key === "parents" ? "children" : key === "mentors" ? "subordinates" : null;
      if (asKind.upKeys.includes(key) || asKind.downKeys.includes(inverse)) { second.children.add(from); first.parents.add(to); }
      if (asKind.downKeys.includes(key) || asKind.upKeys.includes(inverse)) { first.children.add(to); second.parents.add(from); }
    } else if (link[key]) {
      const details = azurTieDetails(first.fm), reverse = azurTieDetails(second.fm);
      const union = UNION_KEYS.includes(key);
      link[key](first, second, union ? "" : azurTieFor(details, to) || azurTieFor(reverse, from));
      if (union) {
        const item = unions.get(pairKey(from, to));
        (item.periods ||= []).push(...active.map((period) => ({ ...period, key })));
      }
    }
  }
  for (const item of unions.values()) {
    if (!item.periods) continue;
    item.periods.sort((a, b) => loreRangeStart(a.from) - loreRangeStart(b.from) || loreRangeEnd(a.to) - loreRangeEnd(b.to));
    const key = item.kind === "marriage" ? "spouses" : item.kind === "partner" ? "partners" : "lovers";
    const period = item.periods.find((reference) => reference.key === key);
    if (!period) continue;
    item.start = yearOf(period.from);
    item.end = yearOf(period.to);
    item.startKey = period.from === null ? null : loreRangeStart(period.from);
    item.endKey = period.to === null ? null : loreRangeEnd(period.to);
    item.divorced = false;
  }
  for (const [id, g] of ghosts) nodes.set(id, g);
  return asKind ? { nodes, unresolved, unions, bonds, kind: asKind } : { nodes, unresolved, unions, bonds, future };
}
// The graph of a tree kind from entries (see treeKinds); kind `family` or none gives the family graph.
const buildKindGraph = (entries, kind) => buildFamilyGraph(entries, kind);

// The partners of a person in life order: by marriage start when written, else as listed in the person's own
// `spouses` / `partners` (listing order counts as time), else by the partner's birth. A dated partner keeps to
// the slots of the dated ones, so undated ones stay where the list puts them. Each record says how the
// union ended: "divorce", "death" (written end in the partner's death year, or the partner died before the
// next marriage began), "end" (some other written end) or null. `only` limits the partners to a set of paths.
function orderPartners(graph, p, only) {
  const n = graph.nodes.get(p);
  if (!n) return [];
  const list = Array.from(n.spouses).filter((q) => graph.nodes.has(q) && (!only || only.has(q)));
  const listed = (q) => (n.listed && n.listed.has(q) ? n.listed.get(q) : Infinity);
  list.sort((a, b) => (listed(a) === listed(b) ? 0 : listed(a) < listed(b) ? -1 : 1) || cmpPeople(graph, a, b));
  const sk = (q) => { const u = unionOf(graph, p, q); return u ? u.startKey : null; };
  const slots = [];
  list.forEach((q, i) => { if (sk(q) !== null) slots.push(i); });
  const dated = slots.map((i) => list[i]).sort((a, b) => sk(a) - sk(b));
  slots.forEach((i, k) => { list[i] = dated[k]; });
  const yr = (k) => (k === null ? null : Math.floor(k / 10000));
  return list.map((q, i) => {
    const u = unionOf(graph, p, q) || {}, death = dateKey(graph.nodes.get(q).fm.end, true);
    let endKey = u.endKey === undefined ? null : u.endKey, endKind = null;
    if (u.divorced) endKind = "divorce";
    else if (endKey !== null) endKind = death !== null && yr(death) === yr(endKey) ? "death" : "end";
    else {
      const nk = i + 1 < list.length ? sk(list[i + 1]) : null;
      if (death !== null && nk !== null && death < nk) { endKind = "death"; endKey = death; }
    }
    return { path: q, union: u, kind: u.kind || "marriage", startKey: sk(q), start: yr(sk(q)), endKey, end: yr(endKey), endKind };
  });
}
// What a union line needs to say: kind, years, how it ended, and the ordinal numbers (ordL for `a`, ordR for `b`)
// that show when that person has two or more partners.
function describeUnion(graph, a, b, only) {
  const u = unionOf(graph, a, b), ra = orderPartners(graph, a, only), rb = orderPartners(graph, b, only);
  const fa = ra.find((r) => r.path === b), fb = rb.find((r) => r.path === a), e = [fa, fb].find((r) => r && r.endKind);
  return {
    periods: u?.periods,
    kind: u ? u.kind : "marriage", start: u && u.start !== null && u.start !== undefined ? u.start : null,
    end: e ? e.end : null, endKind: e ? e.endKind : null,
    ordL: fa && ra.length >= 2 ? ra.indexOf(fa) + 1 : null, ordR: fb && rb.length >= 2 ? rb.indexOf(fb) + 1 : null,
  };
}
// Lines of small text for a bar: ["m. 170", "to 190"]
function unionYears(u) {
  if (!u) return [];
  if (u.periods?.length > 1) return [u.periods.length + " dated periods"];
  const out = [];
  if (u.start !== null && u.start !== undefined) out.push((u.kind === "partner" ? "p. " : u.kind === "lover" ? "l. " : "m. ") + u.start);
  if (u.end !== null && u.end !== undefined) out.push("to " + u.end + (u.endKind === "divorce" ? " div." : ""));
  else if (u.endKind === "divorce") out.push("div.");
  return out;
}
// Children of one person by a different partner: they share a parent, and each has a parent the other lacks.
function halfSiblings(graph, path, only) {
  const n = graph.nodes.get(path), out = new Set();
  if (!n) return [];
  for (const par of n.parents) for (const sib of graph.nodes.get(par).children) {
    if (sib === path || (only && !only.has(sib))) continue;
    const s = graph.nodes.get(sib), common = Array.from(n.parents).filter((x) => s.parents.has(x)).length;
    if (common && common < n.parents.size && common < s.parents.size) out.add(sib);
  }
  return sortedPaths(graph, out);
}
// Words for the tooltip of a line
function describeEdge(graph, e) {
  const nm = (p) => (graph.nodes.has(p) ? graph.nodes.get(p).name : String(p));
  const pad = (y) => String(y).padStart(4, "0");
  if (e.kind === "couple") {
    const u = e.u || {}, s = u.start !== null && u.start !== undefined ? pad(u.start) : "", en = u.end !== null && u.end !== undefined ? pad(u.end) : "";
    const when = s && en ? s + " to " + en : s ? "from " + s : en ? "until " + en : "";
    const history = u.periods?.map((period) => CHARACTER_RELATIONSHIPS[period.key] + " " + relationshipPeriodText(period)).join(", ");
    if (history) return nm(e.from) + " and " + nm(e.to) + " (" + history + ")";
    const how = u.endKind === "divorce" ? "divorced" : u.endKind === "death" ? "ended by death" : "";
    return (u.kind === "partner" ? "Partners: " : u.kind === "lover" ? "Lovers: " : "Marriage: ") + nm(e.from) + " and " + nm(e.to) + (when ? ", " + when : "") + (how ? ", " + how : "");
  }
  if (e.kind === "kin") return "Kin: " + nm(e.from) + " and " + nm(e.to);
  const ps = (e.parents || []).map(nm).join(" and ");
  const conflict = e.conflict ? " (generation conflict)" : "";
  if (graph.kind) return e.kind === "leg" ? nm(e.to) + " " + graph.kind.upWord + " " + ps + conflict : ps + " " + graph.kind.downWord + " the ones below";
  if (e.kind === "leg") return (e.bond ? BOND_WORDS[e.bond].parent.replace(/^./, (c) => c.toUpperCase()) : "Parent") + ": " + ps + " to " + nm(e.to) + conflict;
  return "Parent: " + ps + ", to the children below";
}

function walk(graph, seeds, next) {
  const seen = new Set(seeds), q = Array.from(seeds);
  for (let i = 0; i < q.length; i++) {
    const n = graph.nodes.get(q[i]);
    if (n) for (const x of next(n)) if (!seen.has(x) && graph.nodes.has(x)) { seen.add(x); q.push(x); }
  }
  return seen;
}
// "lineage": ancestors, descendants, siblings and spouses; "whole": the connected component
function familyComponent(graph, startPath, mode) {
  if (!graph.nodes.has(startPath)) return new Set();
  if (mode === "whole") return walk(graph, [startPath], (n) => [...n.parents, ...n.children, ...n.spouses]);
  // "ancestors" and "descendants" follow one direction only, and add the partners so every union shows
  if (mode === "ancestors" || mode === "descendants") {
    const line = walk(graph, [startPath], mode === "ancestors" ? (n) => n.parents : (n) => n.children);
    for (const p of Array.from(line)) for (const s of graph.nodes.get(p).spouses) line.add(s);
    return line;
  }
  const set = new Set([...walk(graph, [startPath], (n) => n.parents), ...walk(graph, [startPath], (n) => n.children)]);
  for (const p of Array.from(set)) for (const par of graph.nodes.get(p).parents) for (const sib of graph.nodes.get(par).children) set.add(sib);
  for (const p of Array.from(set)) for (const s of graph.nodes.get(p).spouses) set.add(s);
  return set;
}

// Cycles along parent -> child edges (someone is their own ancestor): arrays of paths.
function findCycles(graph, only) {
  const color = new Map(), stack = [], out = [], keys = new Set();
  const inScope = (p) => graph.nodes.has(p) && (!only || only.has(p));
  const visit = (p) => {
    color.set(p, 1);
    stack.push(p);
    for (const c of sortedPaths(graph, graph.nodes.get(p).children)) {
      if (!inScope(c)) continue;
      if (!color.get(c)) visit(c);
      else if (color.get(c) === 1) {
        const cyc = stack.slice(stack.indexOf(c)), key = cyc.slice().sort().join("|");
        if (!keys.has(key)) { keys.add(key); out.push(cyc); }
      }
    }
    stack.pop();
    color.set(p, 2);
  };
  for (const p of sortedPaths(graph, Array.from(graph.nodes.keys()).filter(inScope))) if (!color.get(p)) visit(p);
  return out;
}
// BFS from the start node: parent = gen-1, child = gen+1, spouse = same. First assignment wins, so
// contradictory data cannot loop; contradictions are reported in `conflicts`, cycles in `cycles`.
function assignGenerations(nodeSet, graph, startPath) {
  const set = nodeSet instanceof Set ? nodeSet : new Set(nodeSet), gen = new Map();
  const roots = (startPath && set.has(startPath) ? [startPath] : []).concat(sortedPaths(graph, set));
  for (const r of roots) {
    if (gen.has(r)) continue;
    gen.set(r, 0);
    const q = [r];
    for (let i = 0; i < q.length; i++) {
      const n = graph.nodes.get(q[i]), g = gen.get(q[i]);
      const nb = [[n.parents, -1], [n.spouses, 0], [n.children, 1]];
      for (const [s, d] of nb) for (const x of sortedPaths(graph, s)) if (set.has(x) && !gen.has(x)) { gen.set(x, g + d); q.push(x); }
    }
  }
  const conflicts = [];
  for (const p of set) {
    const n = graph.nodes.get(p);
    for (const q of n.parents) if (set.has(q) && gen.get(q) >= gen.get(p)) conflicts.push({ a: q, b: p, kind: "parent" });
    for (const q of n.spouses) if (set.has(q) && p < q && gen.get(q) !== gen.get(p)) conflicts.push({ a: p, b: q, kind: "spouse" });
  }
  const vals = Array.from(new Set(gen.values())).sort((a, b) => a - b);
  const dense = new Map(), layers = vals.map(() => []);
  for (const p of sortedPaths(graph, set)) { dense.set(p, vals.indexOf(gen.get(p))); layers[dense.get(p)].push(p); }
  return { gen: dense, layers, conflicts, cycles: findCycles(graph, set) };
}
// One row of connected partners, in a good left to right order. A person with two partners sits between them
// (first partner left, second right); a person with three or more sits at the left end with the partners to
// the right in order. Every card of the row is tried as the first card and the order with the fewest broken
// rules wins; `pref` breaks ties (the default start).
function arrangeCluster(comp, graph, pref) {
  if (comp.length < 2) return comp.slice();
  const set = new Set(comp), pl = new Map(comp.map((x) => [x, orderPartners(graph, x, set).map((r) => r.path)]));
  // A long chain of partners can show every tie between neighboring cards.
  if (comp.length > 3 && comp.every((p) => pl.get(p).length <= 2)) {
    const ends = comp.filter((p) => pl.get(p).length === 1).sort(pref);
    if (ends.length === 2) {
      const chain = [ends[0]];
      while (chain.length < comp.length) chain.push(pl.get(chain.at(-1)).find((p) => p !== chain.at(-2)));
      return chain;
    }
  }
  const build = (s) => {
    const seq = [s], done = new Set([s]);
    const place = (x) => {
      const ps = pl.get(x), fresh = ps.filter((q) => !done.has(q));
      if (!fresh.length) return;
      const left = ps.length === 2 && ps[0] === fresh[0] ? [fresh[0]] : [], right = fresh.filter((q) => !left.includes(q));
      seq.splice(seq.indexOf(x), 0, ...left);
      seq.splice(seq.indexOf(x) + 1, 0, ...right);
      left.concat(right).forEach((q) => done.add(q));
      left.concat(right).forEach(place);
    };
    place(s);
    return seq;
  };
  const penalty = (seq) => {
    const pos = new Map(seq.map((x, i) => [x, i]));
    let pen = 0;
    for (const x of comp) {
      const ps = pl.get(x);
      if (ps.length === 2 && !(pos.get(ps[0]) < pos.get(x) && pos.get(x) < pos.get(ps[1]))) pen += 1;
      if (ps.length >= 3) ps.forEach((q, i) => { if (pos.get(q) < pos.get(x)) pen += 1; if (i && pos.get(q) < pos.get(ps[i - 1])) pen += 1; });
      ps.forEach((q) => { pen += 0.01 * (Math.abs(pos.get(q) - pos.get(x)) - 1); });
    }
    return pen;
  };
  let best = null, bestPen = Infinity;
  for (const s of comp.slice().sort(pref)) {
    const seq = build(s), pen = penalty(seq);
    if (seq.length === comp.length && pen < bestPen - 1e-9) { best = seq; bestPen = pen; }
  }
  return best || comp.slice().sort(pref);
}
const TREE_SPACING = { w: 124, gapX: 36, siblingGap: 18, coupleGap: 64 };
// Lorebook v2 draws the sign on a bar larger, so partners sit a little further apart
const treeSpacing = () => (typeof document !== "undefined" && document.documentElement.classList.contains("lorebook-v2") ? Object.assign({}, TREE_SPACING, { coupleGap: 76 }) : TREE_SPACING);

// Once sorted by the position at one end, reversed endpoint order means a crossing.
// Ties do not count: children can share a branch and parents can share an anchor.
function countInversions(values) {
  const scratch = new Array(values.length);
  const count = (left, right) => {
    if (right - left < 2) return 0;
    const mid = Math.floor((left + right) / 2);
    let total = count(left, mid) + count(mid, right), a = left, b = mid;
    for (let i = left; i < right; i++) {
      if (a < mid && (b >= right || values[a] <= values[b])) scratch[i] = values[a++];
      else { scratch[i] = values[b++]; total += mid - a; }
    }
    for (let i = left; i < right; i++) values[i] = scratch[i];
    return total;
  };
  return count(0, values.length);
}

const familyRow = (blocks) => blocks.flatMap((block) => block.items.flatMap(({ u }) => u));

// A couple can share a drop even when the child has an additional parent.
function parentSources(parents, graph) {
  const known = new Set(parents);
  const partners = new Map(parents.map((p) => [p, [...graph.nodes.get(p).spouses].filter((q) => known.has(q))]));
  return parents.flatMap((p) => {
    const [q, other] = partners.get(p);
    if (!q || other || partners.get(q).length !== 1) return [[p]];
    return p < q ? [[p, q]] : [];
  });
}

// Score the rendered routes so a large sibling group is judged by its shared rail.
function familyPlacementCost(layout) {
  const spans = [], vertical = [], horizontal = [];
  let unions = 0;
  for (const edge of layout.edges) {
    if (edge.conflict) continue;
    for (let i = 1; i < edge.pts.length; i++) {
      const [x1, y1] = edge.pts[i - 1], [x2, y2] = edge.pts[i];
      if (y1 === y2 && x1 !== x2) {
        const span = Math.abs(x2 - x1);
        horizontal.push({ y: y1, lo: Math.min(x1, x2), hi: Math.max(x1, x2), edge });
        if (edge.kind === "rail") spans.push(span);
        if (edge.kind === "couple") unions += span * (edge.u.kind === "lover" ? 1 : 2);
      } else if (x1 === x2 && y1 !== y2) {
        vertical.push({ x: x1, lo: Math.min(y1, y2), hi: Math.max(y1, y2), edge });
      }
    }
  }
  let crossings = 0;
  for (const h of horizontal) for (const v of vertical) {
    if (h.edge !== v.edge && h.lo < v.x && v.x < h.hi && v.lo < h.y && h.y < v.hi) crossings++;
  }
  return spans.reduce((a, b) => a + b, 0) + 2 * Math.max(0, ...spans) +
    crossings * TREE_SPACING.w / 2 + unions / 2 + layout.width / 4;
}

// Follow the generation sweeps with a bounded search over intact households and partner groups.
function improveFamilyOrder(order, graph, trials) {
  const score = () => familyPlacementCost(layoutTree(order.map(familyRow), { graph }));
  let current = score();
  const tryOrder = (list, proposed) => {
    if (trials <= 0) return;
    const before = list.slice();
    list.splice(0, list.length, ...proposed);
    trials--;
    const next = score();
    if (next < current - 0.01) current = next;
    else list.splice(0, list.length, ...before);
  };
  const moveItems = (list) => {
    for (let from = 0; from < list.length && trials > 0; from++) {
      // Wide rows still get neighboring moves without exhausting the search on one generation.
      const reach = list.length > 8 ? 1 : list.length;
      for (let to = Math.max(0, from - reach); to <= Math.min(list.length - 1, from + reach); to++) {
        if (from === to) continue;
        const proposal = list.slice();
        proposal.splice(to, 0, ...proposal.splice(from, 1));
        tryOrder(list, proposal);
      }
    }
  };
  for (let pass = 0; pass < 4 && trials > 0; pass++) {
    const start = current;
    const rows = pass % 2 ? order : order.slice().reverse();
    for (const blocks of rows) {
      for (const { items } of blocks) {
        for (const { u } of items) {
          if (u.length < 2) continue;
          tryOrder(u, u.slice().reverse());
          if (u.length > 2) moveItems(u);
        }
        if (items.some(({ u }) => u.length > 1)) moveItems(items);
      }
      moveItems(blocks);
    }
    if (start === current) break;
  }
  return current;
}

function refineFamilyOrder(order, graph) {
  const size = order.reduce((n, row) => n + familyRow(row).length, 0);
  if (order.length < 2 || size > 100) return order;
  const trials = Math.min(220, Math.floor(6500 / size));
  // Seed both directions. A single row move can look worse until adjacent generations move too.
  const alternate = order.map((row) => row.slice().reverse().map(({ items }) => ({
    items: items.map(({ a, u }) => ({ a, u: u.slice() })),
  })));
  const first = improveFamilyOrder(order, graph, trials);
  const second = improveFamilyOrder(alternate, graph, trials);
  return second < first ? alternate : order;
}

// Keep siblings and partners together while looking for a row order with fewer crossings.
function orderGenerations(layers, graph, opts) {
  const sweeps = opts && opts.sweeps > 0 ? opts.sweeps : 4, layerOf = new Map();
  layers.forEach((l, i) => l.forEach((p) => layerOf.set(p, i)));
  const cmp = (a, b) => cmpPeople(graph, a, b), above = (p, li) => Array.from(graph.nodes.get(p).parents).filter((x) => layerOf.get(x) === li - 1);
  const unitsOf = (layer, li) => {
    const seen = new Set(), units = [];
    for (const p of sortedPaths(graph, layer)) {
      if (seen.has(p)) continue;
      const comp = [p];
      seen.add(p);
      for (let i = 0; i < comp.length; i++) for (const s of graph.nodes.get(comp[i]).spouses) if (layerOf.get(s) === li && !seen.has(s)) { seen.add(s); comp.push(s); }
      const deg = (x) => Array.from(graph.nodes.get(x).spouses).filter((s) => comp.includes(s)).length;
      const hp = (x) => (above(x, li).length ? 1 : 0);
      units.push(arrangeCluster(comp, graph, (a, b) => deg(a) - deg(b) || hp(b) - hp(a) || cmp(a, b)));
    }
    return units;
  };
  const blocksOf = (layer, li) => {
    const groups = new Map(), out = [];
    for (const u of unitsOf(layer, li)) {
      const a = u.find((m) => above(m, li).length) || u[0], parents = above(a, li).sort();
      const key = parents.length ? JSON.stringify(parents) : null;
      if (key !== null && groups.has(key)) groups.get(key).items.push({ u, a });
      else { const b = { items: [{ u, a }] }; out.push(b); if (key !== null) groups.set(key, b); }
    }
    out.forEach((b) => b.items.sort((x, y) => cmp(x.a, y.a)));
    return out;
  };
  const members = (b) => b.items.reduce((a, it) => a.concat(it.u), []);
  const order = layers.map((l, i) => blocksOf(l, i));
  if (order.length) order[0].sort((a, b) => cmp(a.items[0].a, b.items[0].a));
  const strips = layers.slice(1).map((layer, i) => layer.flatMap((child) =>
    parentSources(above(child, i + 1), graph).map((parents) => ({ parents, child }))));
  const { w, gapX, siblingGap, coupleGap } = treeSpacing();
  const pos = new Map();
  const reindex = (li) => {
    let x = 0;
    const cards = [];
    for (const block of order[li]) {
      for (const { u } of block.items) {
        for (const p of u) { cards.push([p, x + w / 2]); x += w + coupleGap; }
        x += siblingGap - coupleGap;
      }
      x += gapX - siblingGap;
    }
    const center = (x - gapX) / 2;
    for (const [p, cx] of cards) pos.set(p, cx - center);
  };
  order.forEach((_, i) => reindex(i));
  const score = (li) => {
    let crossings = 0, length = 0;
    for (const strip of [strips[li - 1], strips[li]]) {
      if (!strip) continue;
      const pairs = strip.map(({ parents, child }) => [mean(parents.map((p) => pos.get(p))), pos.get(child)]);
      pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      crossings += countInversions(pairs.map((pair) => pair[1]));
      for (const [a, b] of pairs) length += Math.abs(a - b);
    }
    return { crossings, length };
  };
  const improves = (candidate, current) => candidate.crossings < current.crossings ||
    (candidate.crossings === current.crossings && candidate.length < current.length - 0.01);
  const sortLayer = (li, ref, up) => {
    const before = order[li], current = score(li);
    const rows = order[li].map((b) => {
      const ms = members(b), refs = [];
      for (const m of ms) for (const x of up ? graph.nodes.get(m).parents : graph.nodes.get(m).children) if (layerOf.get(x) === ref) refs.push(pos.get(x));
      const cur = mean(ms.map((m) => pos.get(m)));
      return { b, cur, k: refs.length ? mean(refs) : cur };
    });
    order[li] = rows.sort((a, c) => a.k - c.k || a.cur - c.cur).map((r) => r.b);
    reindex(li);
    if (!improves(score(li), current)) { order[li] = before; reindex(li); }
  };
  for (let s = 0; order.length > 1 && s < sweeps; s++) {
    for (let i = 1; i < order.length; i++) sortLayer(i, i - 1, true);
    for (let i = order.length - 2; i >= 0; i--) sortLayer(i, i + 1, false);
    // Refine adjacent blocks and partner orientation. Keep birth order within a sibling block
    // unless a partner's other family makes another order noticeably easier to follow.
    const first = s % 2 === 0;
    for (let i = 0; i < order.length; i++) {
      const li = first ? i : order.length - 1 - i, blocks = order[li];
      let current = score(li);
      const trySwap = (list, left, right) => {
        [list[left], list[right]] = [list[right], list[left]];
        reindex(li);
        const candidate = score(li);
        if (improves(candidate, current)) { current = candidate; return; }
        [list[left], list[right]] = [list[right], list[left]];
        reindex(li);
      };
      for (let j = 1; j < blocks.length; j++) {
        const k = first ? j : blocks.length - j;
        trySwap(blocks, k - 1, k);
      }
      for (const { items } of blocks) {
        for (let j = 1; j < items.length; j++) {
          const k = first ? j : items.length - j;
          if (items[k - 1].u.length === 1 && items[k].u.length === 1) continue;
          trySwap(items, k - 1, k);
        }
        for (const { u } of items) if (u.length === 2) trySwap(u, 0, 1);
      }
    }
  }
  return (graph.kind ? order : refineFamilyOrder(order, graph)).map(familyRow);
}
// layers: ordered arrays of paths. Returns {nodes: Map path -> {x,y,w,h,kin?}, edges, width, height, rows}.
// edges: {kind: "couple"|"drop"|"rail"|"leg"|"kin", pts: [[x,y],...]}
//  couple: style "line" (straight between neighbours), "bracket" (a rectangular arc below the cards), "arc" (over the
//          cards, for partners not next to each other) or "line" vertical; `mid` is the middle of the bar, `u` says
//          what kind of union it is and how it ended (see describeUnion). A couple's children hang from `mid`.
//  drop, rail, leg: parent to child lines, `parents` lists the parents; a leg also has `to` (the child).
// Partners sit in a cluster (a run of cards in a row). Partners of a person with three or more partners are joined
// by brackets at growing depth, so bars never cross each other or a card. A row gets taller by its deepest bracket.
function layoutTree(layers, opts) {
  const o = Object.assign({ h: 64, gapY: 64, pad: 24, graph: null, kin: null, rounds: 8, lvl0: 16, lvlH: 14, railH: 12 }, treeSpacing(), opts || {});
  const g = o.graph, step = o.w + o.coupleGap;
  const isSp = (a, b) => !!(g && g.nodes.has(a) && g.nodes.get(a).spouses.has(b));
  const layerOf = new Map(), clOf = new Map();
  layers.forEach((l, i) => l.forEach((p) => layerOf.set(p, i)));
  const cls = layers.map((layer, li) => {
    const out = [], index = new Map(layer.map((p, i) => [p, i]));
    let start = 0, end = 0;
    layer.forEach((p, i) => {
      // A cluster can connect through a partner to its right. Keep the entire span together.
      for (const spouse of g?.nodes.get(p)?.spouses || []) end = Math.max(end, index.get(spouse) ?? i);
      if (i < end) return;
      const m = layer.slice(start, i + 1);
      out.push({ m, x: 0, wd: o.w + (m.length - 1) * step, li });
      start = end = i + 1;
    });
    return out;
  });
  const off = (p) => clOf.get(p).m.indexOf(p) * step + o.w / 2;
  const cxAbs = (p) => clOf.get(p).x + off(p);
  // the unions inside one cluster, in cluster coordinates: straight between neighbours, else a bracket
  const planUnions = (c) => {
    c.us = []; c.levels = 0;
    const ctr = (i) => i * step + o.w / 2;
    for (let i = 0; i < c.m.length; i++) for (let j = i + 1; j < c.m.length; j++) if (isSp(c.m[i], c.m[j])) c.us.push({ l: c.m[i], r: c.m[j], i, j });
    const cnt = (p) => c.m.filter((q) => isSp(p, q)).length;
    c.us.forEach((u) => { u.bracket = u.j - u.i > 1 || cnt(u.l) >= 3 || cnt(u.r) >= 3; u.mx = (u.i * step + o.w + u.j * step) / 2; });
    const br = c.us.filter((u) => u.bracket), ends = new Map();
    const add = (idx, u, key, other) => { if (!ends.has(idx)) ends.set(idx, []); ends.get(idx).push({ u, key, other }); };
    br.forEach((u) => { add(u.i, u, "lx", ctr(u.j)); add(u.j, u, "rx", ctr(u.i)); });
    // on a card's lower edge: bars going left (nearest first), then bars going right (farthest first)
    ends.forEach((list, idx) => {
      const L = list.filter((e) => e.other < ctr(idx)).sort((a, b) => b.other - a.other), R = list.filter((e) => e.other > ctr(idx)).sort((a, b) => b.other - a.other), all = L.concat(R);
      all.forEach((e, s) => { e.u[e.key] = idx * step + (o.w * (s + 1)) / (all.length + 1); });
    });
    br.sort((a, b) => (a.rx - a.lx) - (b.rx - b.lx) || a.lx - b.lx);
    const done = [];
    br.forEach((u) => {
      u.level = 1 + Math.max(0, ...done.filter((v) => Math.max(u.lx, v.lx) < Math.min(u.rx, v.rx)).map((v) => v.level));
      u.mx = (u.lx + u.rx) / 2;
      done.push(u);
      c.levels = Math.max(c.levels, u.level);
    });
  };
  cls.forEach((l) => l.forEach((c) => { c.m.forEach((p) => clOf.set(p, c)); planUnions(c); }));
  // child groups: children with the same parents. A group of two partners hangs from the middle of their bar.
  const gl = [], gof = new Map(), detours = [];
  if (g) {
    const by = new Map();
    layerOf.forEach((li, p) => {
      const ps = [];
      for (const parent of Array.from(g.nodes.get(p)?.parents || []).sort()) {
        const row = layerOf.get(parent);
        if (row === li - 1) ps.push(parent);
        else if (row !== undefined) detours.push({ parent, child: p, row, conflict: row >= li });
      }
      if (!ps.length) return;
      const key = JSON.stringify(ps);
      if (!by.has(key)) { const gr = { ps, cs: [], row: li - 1 }; by.set(key, gr); gl.push(gr); }
      by.get(key).cs.push(p);
      gof.set(p, by.get(key));
    });
    gl.forEach((gr) => {
      gr.anchors = parentSources(gr.ps, g).map(([p, q]) => {
        const c = clOf.get(p);
        const u = q && c.us.find((v) => (v.l === p && v.r === q) || (v.l === q && v.r === p));
        return u ? { c, dx: u.mx, u } : { c, dx: off(p), p };
      });
    });
  }
  for (const row of cls) {
    let x = 0;
    const childGroups = row.map((c) => new Set(c.m.map((p) => gof.get(p)).filter(Boolean)));
    row.forEach((c, i) => {
      c.minX = x;
      const siblings = childGroups[i + 1] && [...childGroups[i]].some((gr) => childGroups[i + 1].has(gr));
      x += c.wd + (siblings ? Math.min(o.siblingGap, o.gapX) : o.gapX);
      c.leads = [];
      c.follows = childGroups[i];
    });
    for (const c of row) c.x = c.minX - (x - o.gapX) / 2;
  }
  for (const gr of gl) for (const a of gr.anchors) a.c.leads.push({ gr, a });

  const abs = (a) => a.c.x + a.dx;
  const childCenter = (gr) => (cxAbs(gr.cs[0]) + cxAbs(gr.cs.at(-1))) / 2;
  const retarget = (row) => {
    const runs = [];
    row.forEach((c, i) => {
      const wants = c.leads.map(({ gr, a }) => childCenter(gr) - a.dx);
      for (const gr of c.follows) wants.push(c.x + mean(gr.anchors.map(abs)) - childCenter(gr));
      runs.push({ from: i, weight: Math.max(1, wants.length), offset: (wants.length ? mean(wants) : c.x) - c.minX });
      // Subtract minimum spacing and merge conflicting runs at their weighted mean.
      // This leaves each row as close to its preferred positions as spacing permits.
      while (runs.length >= 2 && runs.at(-2).offset > runs.at(-1).offset) {
        const right = runs.pop(), left = runs.at(-1);
        left.offset = (left.offset * left.weight + right.offset * right.weight) / (left.weight + right.weight);
        left.weight += right.weight;
      }
    });
    runs.forEach((run, i) => {
      for (let j = run.from; j < (runs[i + 1]?.from ?? row.length); j++) row[j].x = row[j].minX + run.offset;
    });
  };
  for (let r = 0; gl.length && r < o.rounds; r++) {
    for (let li = 0; li < cls.length; li++) retarget(cls[r % 2 ? cls.length - 1 - li : li]);
  }
  // Give separate branches from the same parent distinct outlets along the bottom of the card.
  const ports = new Map();
  for (const gr of gl) for (const a of gr.anchors) {
    if (!a.p) continue;
    if (!ports.has(a.p)) ports.set(a.p, []);
    ports.get(a.p).push({ a, x: childCenter(gr) });
  }
  for (const branches of ports.values()) {
    branches.sort((a, b) => a.x - b.x);
    const spacing = Math.min(16, o.w / (branches.length + 1));
    branches.forEach(({ a }, i) => { a.dx += (i - (branches.length - 1) / 2) * spacing; });
  }
  // kin row and the shift that puts the leftmost card at the padding
  const kinNames = o.kin && layerOf.has(o.kin.focus) ? o.kin.paths.filter((p) => !layerOf.has(p)) : [];
  const kinX = [];
  if (kinNames.length) {
    let kx = cxAbs(o.kin.focus) - (kinNames.length * o.w + (kinNames.length - 1) * o.gapX) / 2;
    kinNames.forEach(() => { kinX.push(kx); kx += o.w + o.gapX; });
  }
  let minX = Infinity;
  cls.forEach((l) => l.forEach((c) => { minX = Math.min(minX, c.x); }));
  kinX.forEach((x) => { minX = Math.min(minX, x); });
  const shift = o.pad - (isFinite(minX) ? minX : 0);
  cls.forEach((l) => l.forEach((c) => { c.x += shift; }));
  // rails of the groups of one row at different heights when their spans meet
  gl.forEach((gr) => {
    gr.dropXs = gr.anchors.map(abs);
    gr.legXs = gr.cs.map(cxAbs);
    const xs = gr.dropXs.concat(gr.legXs);
    gr.lo = Math.min.apply(null, xs); gr.hi = Math.max.apply(null, xs);
  });
  const lanesByRow = layers.map(() => []);
  gl.slice().sort((a, b) => a.lo - b.lo || a.hi - b.hi).forEach((gr) => {
    const lanes = lanesByRow[gr.row];
    const lane = lanes.find((v) => v.at(-1).hi + 6 <= gr.lo);
    if (lane) lane.push(gr);
    else lanes.push([gr]);
  });
  const hits = (xs, gr) => xs.filter((x) => gr.lo <= x && x <= gr.hi).length;
  const crossings = (upper, lower) => upper.reduce((count, a) => count + lower.reduce(
    (sum, b) => sum + hits(a.legXs, b) + hits(b.dropXs, a), 0), 0);
  for (const lanes of lanesByRow) {
    for (let pass = 0; pass < lanes.length; pass++) {
      let changed = false;
      for (let i = 1; i < lanes.length; i++) {
        const upper = lanes[i - 1], lower = lanes[i];
        if (crossings(lower, upper) >= crossings(upper, lower)) continue;
        [lanes[i - 1], lanes[i]] = [lower, upper];
        changed = true;
      }
      if (!changed) break;
    }
    lanes.forEach((lane, slot) => lane.forEach((gr) => { gr.slot = slot; }));
  }
  const slotsN = lanesByRow.map((lanes) => lanes.length);
  const zone = layers.map((_, li) => { const lv = Math.max(0, ...cls[li].map((c) => c.levels)); return lv ? o.lvl0 + (lv - 1) * o.lvlH + 8 : 0; });
  const gapEff = layers.map((_, li) => Math.max(o.gapY, 30 + slotsN[li] * o.railH));
  const ys = [];
  let yy = o.pad;
  layers.forEach((_, li) => { ys[li] = yy; yy += o.h + zone[li] + gapEff[li]; });
  const nodes = new Map();
  cls.forEach((l, li) => l.forEach((c) => c.m.forEach((p, i) => nodes.set(p, { x: c.x + i * step, y: ys[li], w: o.w, h: o.h }))));
  const last = layers.length - 1, kinY = last >= 0 ? ys[last] + o.h + zone[last] + o.gapY * 1.2 : o.pad;
  kinNames.forEach((p, i) => nodes.set(p, { x: kinX[i] + shift, y: kinY, w: o.w, h: o.h, kin: true }));
  let W = 0, H = last >= 0 ? ys[last] + o.h + zone[last] : 0;
  nodes.forEach((b) => { W = Math.max(W, b.x + b.w); H = Math.max(H, b.y + b.h); });

  const edges = [], seen = new Set(), bottom = (b) => b.y + b.h, mid = (b) => b.x + b.w / 2, only = new Set(layerOf.keys());
  const lvlY = (row, level) => ys[row] + o.h + o.lvl0 + (level - 1) * o.lvlH;
  if (g) {
    for (const [a, A] of nodes) {
      if (A.kin) continue;
      for (const b of g.nodes.get(a).spouses) {
        const B = nodes.get(b), key = pairKey(a, b);
        if (!B || B.kin || seen.has(key)) continue;
        seen.add(key);
        const [l, r] = A.x <= B.x ? [a, b] : [b, a], L = nodes.get(l), R = nodes.get(r), ca = clOf.get(l), cb = clOf.get(r);
        let e;
        if (L.y === R.y && ca === cb) {
          const u = ca.us.find((v) => v.l === l && v.r === r);
          if (u && u.bracket) {
            const ly = lvlY(ca.li, u.level), ax = ca.x + u.lx, bx = ca.x + u.rx;
            e = { style: "bracket", pts: [[ax, bottom(L)], [ax, ly], [bx, ly], [bx, bottom(R)]], mid: [(ax + bx) / 2, ly] };
          } else e = { style: "line", pts: [[L.x + o.w, L.y + o.h / 2], [R.x, R.y + o.h / 2]], mid: [(L.x + o.w + R.x) / 2, L.y + o.h / 2] };
        } else if (L.y === R.y) {
          e = { style: "arc", pts: [[mid(L), L.y], [mid(L), L.y - 12], [mid(R), R.y - 12], [mid(R), R.y]], mid: [(mid(L) + mid(R)) / 2, L.y - 12] };
        } else {
          const [u, d] = L.y <= R.y ? [L, R] : [R, L];
          e = { style: "line", pts: [[mid(u), bottom(u)], [mid(d), d.y]], mid: [(mid(u) + mid(d)) / 2, (bottom(u) + d.y) / 2] };
        }
        edges.push(Object.assign({ kind: "couple", from: l, to: r, u: describeUnion(g, l, r, only) }, e));
      }
    }
    for (const gr of gl) {
      const C = gr.cs.map((c) => nodes.get(c)), row = gr.row;
      const rail = ys[row] + o.h + zone[row] + gapEff[row] / 2 + (gr.slot - (slotsN[row] - 1) / 2) * o.railH;
      const anchors = gr.anchors.map(({ c, p, u }, i) => [
        gr.dropXs[i], u ? (u.bracket ? lvlY(c.li, u.level) : ys[row] + o.h / 2) : bottom(nodes.get(p)),
      ]);
      anchors.forEach((a) => edges.push({ kind: "drop", pts: [a, [a[0], rail]], parents: gr.ps }));
      const xs = anchors.map((a) => a[0]).concat(C.map(mid)), lo = Math.min.apply(null, xs), hi = Math.max.apply(null, xs);
      if (hi > lo) edges.push({ kind: "rail", pts: [[lo, rail], [hi, rail]], parents: gr.ps });
      // a leg is drawn as adopted, step or foster only when every parent of the group is tied to the child that way
      const legBond = (c) => { const bs = gr.ps.map((p) => bondOf(g, p, c)); return bs.every(Boolean) ? bs[0] : null; };
      gr.cs.forEach((c, i) => edges.push({ kind: "leg", pts: [[mid(C[i]), rail], [mid(C[i]), C[i].y]], to: c, parents: gr.ps, bond: legBond(c) }));
    }
  }
  const F = kinNames.length && nodes.get(o.kin.focus);
  kinNames.forEach((p) => edges.push({ kind: "kin", pts: [[mid(F), bottom(F)], [mid(nodes.get(p)), nodes.get(p).y]], from: o.kin.focus, to: p }));
  // Long links and generation conflicts run outside the cards, with an arrow at the child.
  const right = W;
  let left = o.pad;
  for (const { parent, child, row, conflict } of detours) {
    const a = nodes.get(parent), b = nodes.get(child);
    const x = mid(a) + mid(b) <= o.pad + right ? (left -= 14) : (W += 14);
    const fromY = bottom(a) + zone[row] + 12, toY = b.y - 12;
    const pts = [[mid(a), bottom(a)], [mid(a), fromY], [x, fromY], [x, toY], [mid(b), toY], [mid(b), b.y]];
    edges.push({ kind: "leg", pts, to: child, parents: [parent], bond: bondOf(g, parent, child), conflict });
    H = Math.max(H, fromY);
  }
  const extraPad = o.pad - left;
  if (extraPad) {
    for (const node of nodes.values()) node.x += extraPad;
    for (const e of edges) {
      for (const pt of e.pts) pt[0] += extraPad;
      if (e.mid) e.mid[0] += extraPad;
    }
    W += extraPad;
  }
  return { nodes, edges, width: W + o.pad, height: H + o.pad, rows: ys };
}
// One row of people and their marriages: the best order for them and the bars between them (no children).
function layoutMarriages(graph, paths, opts) {
  const order = orderGenerations([sortedPaths(graph, paths)], graph)[0];
  return Object.assign({ order }, layoutTree([order], Object.assign({ graph }, opts || {})));
}
// Messages about data problems; `only` (a Set of paths) limits them to people on screen.
function findProblems(graph, only) {
  const found = [], nm = (p) => graph.nodes.get(p).name, yr = (k) => Math.floor(k / 10000);
  for (const cyc of findCycles(graph)) found.push({ paths: cyc, msg: nm(cyc[0]) + (graph.kind ? " is above themselves (" : " is their own ancestor (") + cyc.map(nm).concat(nm(cyc[0])).join(" > ") + ")" });
  // births, parent counts and bonds are about families only
  if (!graph.kind) for (const n of graph.nodes.values()) {
    const cb = birthOf(graph, n.path);
    for (const p of n.parents) {
      const pb = birthOf(graph, p);
      if (cb !== null && pb !== null && pb > cb) found.push({ paths: [n.path, p], msg: nm(p) + " (b. " + yr(pb) + ") is a parent of " + n.name + " (b. " + yr(cb) + ") but was born later" });
    }
    // adoptive, step and foster parents do not count: a child may have two birth parents and more besides
    const birth = Array.from(n.parents).filter((p) => !bondOf(graph, p, n.path));
    if (birth.length > 2) found.push({ paths: [n.path], msg: n.name + " has " + birth.length + " parents listed (" + sortedPaths(graph, birth).map(nm).join(", ") + ")" });
  }
  for (const u of graph.unresolved || []) if (graph.nodes.has(u.path)) found.push({ paths: [u.path], msg: "No note yet for \"" + u.name + "\" (" + u.key + " of " + nm(u.path) + ")" });
  return found.filter((f) => !only || f.paths.some((p) => only.has(p))).map((f) => f.msg);
}
// "parent", "child", "spouse", "sibling", "kin", then wider labels
function relationOf(graph, focusPath, path, ctx) {
  const f = graph.nodes.get(focusPath), n = graph.nodes.get(path);
  if (!f || !n) return "";
  if (focusPath === path) return "focus";
  if (f.parents.has(path)) { const b = bondOf(graph, path, focusPath); if (b) return BOND_WORDS[b].parent; }
  if (f.children.has(path)) { const b = bondOf(graph, focusPath, path); if (b) return BOND_WORDS[b].child; }
  for (const [set, label] of [[f.parents, "parent"], [f.children, "child"], [f.spouses, "spouse"]]) if (set.has(path)) return label === "spouse" ? (["partner", "lover"].includes((unionOf(graph, focusPath, path) || {}).kind) ? unionOf(graph, focusPath, path).kind : label) : label;
  if (Array.from(f.parents).some((p) => n.parents.has(p))) return "sibling";
  if (f.kin.has(path)) return "kin";
  if (((ctx && ctx.up) || walk(graph, [focusPath], (x) => x.parents)).has(path)) return "ancestor";
  if (((ctx && ctx.down) || walk(graph, [focusPath], (x) => x.children)).has(path)) return "descendant";
  return "relative";
}
// What a card says about its place next to the focus in a tree kind, in the kind's words ("commands Mira",
// "reports to Mira", "above Mira"); "" for the focus and for a graph without a kind.
function kindRelation(graph, focusPath, path, rel) {
  const k = graph && graph.kind, f = graph && graph.nodes.get(focusPath);
  if (!k || !f || !rel || rel === "focus") return "";
  const fn = f.name;
  if (rel === "parent") return k.downWord + " " + fn;
  if (rel === "child") return k.upWord + " " + fn;
  if (rel === "ancestor") return "above " + fn;
  if (rel === "descendant") return "below " + fn;
  if (rel === "sibling") return "same level as " + fn;
  return "";
}
// Whole pipeline, pure: entries + focus -> everything the view draws. `kind` (see treeKinds) picks another
// hierarchy than the family; kin and unions never appear in it.
function computeTree(entries, focusPath, mode, showKin, kind, options) {
  const graph = buildFamilyGraph(entries, kind, options), focus = graph.nodes.get(focusPath);
  if (!focus) return { graph, empty: true, set: new Set(), problems: [] };
  const set = familyComponent(graph, focusPath, mode);
  const kin = showKin && !graph.kind ? sortedPaths(graph, focus.kin).filter((k) => !set.has(k)) : [];
  const problems = findProblems(graph, set);
  if (set.size <= 1 && !kin.length) return { graph, empty: true, set, problems };
  const ag = assignGenerations(set, graph, focusPath);
  ag.conflicts.forEach((c) => problems.push(graph.nodes.get(c.a).name + " and " + graph.nodes.get(c.b).name + ": generations contradict each other (" + c.kind + ")"));
  const layers = orderGenerations(ag.layers, graph);
  const layout = layoutTree(layers, { graph, kin: kin.length ? { focus: focusPath, paths: kin } : null });
  return { graph, set, layers, layout, ag, problems, empty: false };
}
// ---------- view ----------
function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const NS = "http://www.w3.org/2000/svg";
  const excluded = () => {
    const ex = plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [];
    return (p) => ex.some((x) => x && p.startsWith(x)) || !azurPathVisible(p);
  };
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const isEntryFm = (fm) => !!fm && ENTRY_TYPES.includes(String(flat(fm.type)[0] || "").trim().toLowerCase());
  const isEntryFile = (f) => f instanceof obsidian.TFile && f.extension === "md" && isEntryFm(fmOf(f));
  const svg = (parent, tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    parent.appendChild(e);
    return e;
  };
  // Lorebook v2 is checked every time something is drawn, so switching the styling on needs no reload.
  const v2On = () => document.documentElement.classList.contains("lorebook-v2");
  const pathD = (pts) => pts.map((p, i) => (i ? "L" : "M") + p[0] + " " + p[1]).join(" ");
  function deceasedMark(parent, x, y) {
    const mark = svg(parent, "g", { transform: "translate(" + x + " " + y + ")", "aria-hidden": "true" });
    svg(mark, "circle", { class: "azur-family-deceased-bg", r: 7 });
    svg(mark, "path", { class: "azur-family-deceased-cross", d: "M0 -4 V4 M-3 -1 H3" });
  }
  // The small sign in the middle of a bar: two interlocked rings for a marriage, a filled dot for partners.
  function glyph(parent, kind) {
    if (kind === "lover") {
      svg(parent, "rect", { class: "azur-family-mark-bg", x: -6, y: -5.5, width: 12, height: 11 });
      svg(parent, "path", { class: "azur-family-heart", d: "M0 3.6 C-.3 2 -4 1.4 -4 -1.2 C-4 -2.9 -1.6 -3.8 0 -1.8 C1.6 -3.8 4 -2.9 4 -1.2 C4 1.4 .3 2 0 3.6 Z" });
    } else if (kind === "partner") {
      svg(parent, "rect", { class: "azur-family-mark-bg", x: -5, y: -5, width: 10, height: 10 });
      svg(parent, "circle", { class: "azur-family-dot", cx: 0, cy: 0, r: 3 });
    } else {
      svg(parent, "rect", { class: "azur-family-mark-bg", x: -8, y: -5.5, width: 16, height: 11 });
      svg(parent, "circle", { class: "azur-family-ring", cx: -2.8, cy: 0, r: 3.8 });
      svg(parent, "circle", { class: "azur-family-ring", cx: 2.8, cy: 0, r: 3.8 });
    }
  }
  function collectEntries(focusPath) {
    const inScope = azurScope(plugin.settings, focusPath);
    return app.vault.getMarkdownFiles().map((f) => ({ f, fm: inScope(f.path) ? fmOf(f) : null })).filter((x) => isEntryFm(x.fm))
      .map((x) => ({ path: x.f.path, name: x.f.basename, category: flat(x.fm.category)[0] || "", fm: x.fm }));
  }

  class FamilyView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      Object.assign(this, { file: null, kindId: "family", kindSig: "", headerLabel: "", mode: "lineage", showKin: false, legend: false, relationshipYear: null, history: [], scale: 1, autoFit: true, tree: null, svgEl: null, shown: new Set(), dragged: false, endDrag: null, closed: false, unsubFocus: null, focusSeen: new Map() });
      this.followSoon = makeDebounce(() => this.follow(), 300);
      this.renderSoon = makeDebounce(() => this.render(), 500);
      this.yearSoon = makeDebounce(() => this.applyYear(), 250);
      // a picture was measured: draw again, keeping the zoom and the place in the canvas
      this.focusSoon = makeDebounce(() => {
        if (this.closed || !this.canvasEl) return;
        const fit = this.autoFit;
        this.autoFit = false;
        this.render();
        this.autoFit = fit;
      }, 200);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return this.kind().label; }
    getIcon() { return this.isKindTree() ? "git-fork" : "git-branch"; }
    get relationshipYear() { return plugin.worldYear ?? this.localYear ?? null; }
    set relationshipYear(value) { this.localYear = value; }
    getState() { return { path: this.file ? this.file.path : null, mode: this.mode, kin: this.showKin, legend: this.legend, kind: this.kindId, year: this.localYear }; }
    syncYear() {
      if (!this.yearInput) return;
      this.yearInput.disabled = plugin.worldYear != null;
      this.yearInput.value = this.relationshipYear ?? "";
    }
    onLorebookYearChange() {
      this.yearSoon.cancel();
      this.syncYear();
      this.autoFit = true;
      this.render();
    }
    applyYear() {
      const year = azurDateFilterValue(this.yearInput.value);
      if (year === undefined || year === this.relationshipYear) return;
      this.relationshipYear = year;
      this.autoFit = true;
      this.render();
      app.workspace.requestSaveLayout?.();
    }
    // the tree kinds on offer (built in, with the user's own from the settings) and the one in use
    kinds() { return treeKinds(plugin.settings); }
    kind() { return treeKindById(plugin.settings, this.kindId); }
    isKindTree() { return isKindTree(this.kind()); }
    setKind(id, silent) {
      const k = String(id || "family");
      if (k === this.kindId) return;
      this.kindId = k; this.autoFit = true;
      if (!silent) this.render();
    }
    // used by the open commands: another kind and/or another entry, drawn once
    showKind(id, file) {
      if (id) this.setKind(id, true);
      if (file) this.setFile(file, true);
      this.autoFit = true; this.render();
    }
    async setState(state, result) {
      if (state) {
        const f = state.path ? app.vault.getAbstractFileByPath(state.path) : null;
        if (f instanceof obsidian.TFile) this.file = f;
        if (["lineage", "ancestors", "descendants", "whole"].includes(state.mode)) this.mode = state.mode;
        if (typeof state.kin === "boolean") this.showKin = state.kin;
        if (typeof state.legend === "boolean") this.legend = state.legend;
        if (typeof state.kind === "string" && state.kind) this.kindId = state.kind;
        this.relationshipYear = loreDateValue(state.year);
        this.syncYear();
      }
      await super.setState(state, result);
      this.autoFit = true; this.render();
    }
    async onOpen() {
      const root = this.contentEl;
      root.addClass("azur-family");
      const bar = root.createEl("header", { cls: "azur-family-toolbar azur-view-bar" });
      const btn = (parent, text, fn) => { const b = parent.createEl("button", { cls: "azur-family-btn", text }); b.addEventListener("click", fn); return b; };
      this.backBtn = btn(bar, "Back", () => this.goBack());
      this.titleEl = bar.createEl("h2", { cls: "azur-family-title azur-view-title" });
      this.kindSel = bar.createEl("select", { cls: "azur-family-select azur-family-kindsel" });
      this.kindSel.setAttribute("aria-label", "Kind of tree");
      this.kindSel.addEventListener("change", () => {
        this.setKind(this.kindSel.value);
        try { app.workspace.requestSaveLayout(); } catch (e) { /* the kind is kept for this session */ }
      });
      // Lorebook v2 shows the kinds of tree as a row of buttons; the style sheet of v2 swaps them for the select.
      this.kindSeg = bar.createDiv({ cls: "azur-family-seg azur-family-kindseg" });
      this.kindSeg.style.display = "none";
      this.kindBtns = {};
      const seg = bar.createDiv({ cls: "azur-family-seg azur-family-modeseg" });
      this.modeBtns = {};
      [["lineage", MODE_WORDS.family.lineage], ["ancestors", MODE_WORDS.family.ancestors], ["descendants", MODE_WORDS.family.descendants], ["whole", MODE_WORDS.family.whole]].forEach(([k, t]) => { this.modeBtns[k] = btn(seg, t, () => { this.mode = k; this.autoFit = true; this.render(); }); });
      this.kinBtn = btn(bar, "Show kin", () => { this.showKin = !this.showKin; this.autoFit = true; this.render(); });
      const year = this.yearInput = bar.createEl("input", { cls: "azur-family-select azur-relations-year", type: "text",
        attr: { placeholder: "All dates", "aria-label": "Family tree date", title: `Use ${LORE_DATE_FORMAT}. Clear for all dates.` } });
      this.syncYear();
      const applyYear = () => { this.yearSoon.cancel(); this.applyYear(); };
      year.addEventListener("input", () => this.yearSoon());
      year.addEventListener("change", applyYear);
      year.addEventListener("keydown", (event) => { if (event.key === "Enter") applyYear(); });
      const tools = bar.createDiv({ cls: "azur-family-tools" });
      this.stopLink = azurFocusLink(this, plugin, {
        id: "family", toolbar: tools, cls: "azur-family-btn",
        onFocus: ({ path }) => this.followCharacter(path),
      });
      this.legendBtn = btn(tools, "Legend", () => { this.legend = !this.legend; this.updateToolbar(); this.updateLegend(); });
      btn(tools, "Fit", () => { this.autoFit = true; this.fit(); this.centerFocus(); });
      this.saveBtn = btn(tools, (typeof document !== "undefined" && document.documentElement.classList.contains("lorebook-v2")) ? "Save" : "Save picture", () => this.savePicture()); this.saveBtn.setAttribute("title", "Save picture");
      const zoomOut = btn(tools, "−", () => this.zoomStep(1 / 1.25)); zoomOut.setAttribute("aria-label", "Zoom out"); zoomOut.addClass("azur-family-zoom");
      const zoomIn = btn(tools, "+", () => this.zoomStep(1.25)); zoomIn.setAttribute("aria-label", "Zoom in"); zoomIn.addClass("azur-family-zoom");
      if (azurIsTouch()) bar.createSpan({ cls: "azur-family-hint", text: "Pinch to zoom, drag to pan" });
      this.areaEl = root.createDiv({ cls: "azur-family-area" });
      this.canvasEl = this.areaEl.createDiv({ cls: "azur-family-canvas" });
      this.legendEl = this.areaEl.createDiv({ cls: "azur-family-legend" });
      this.footEl = root.createDiv({ cls: "azur-family-foot" });
      azurFoldViewHeader(this, plugin, root, bar, {
        panels: [this.legendEl, this.footEl], onToggle: () => { if (this.autoFit) { this.fit(); this.centerFocus(); } },
      });
      this.registerDomEvent(this.canvasEl, "wheel", (ev) => this.onWheel(ev), { passive: false });
      this.registerDomEvent(this.canvasEl, "mousedown", (ev) => this.onDown(ev));
      azurPinch(this.canvasEl, (f, x, y) => this.zoomAt(f, x, y), (el, t, fn, o) => this.registerDomEvent(el, t, fn, o));
      this.registerEvent(app.workspace.on("file-open", () => this.followSoon()));
      this.registerEvent(app.workspace.on("active-leaf-change", (leaf) => { if (leaf !== this.leaf) this.followSoon(); }));
      this.registerEvent(app.metadataCache.on("changed", (file, data, cache) => {
        const fm = cache && cache.frontmatter;
        if (this.file && (this.shown.has(file.path) || this.tree?.graph.future?.has(file.path) ||
          (fm && (fm[RELATIONSHIP_PERIODS] || REL_KEYS.concat(this.kind().upKeys, this.kind().downKeys).some((k) => fm[k]))))) this.renderSoon();
      }));
      this.registerEvent(app.metadataCache.on("deleted", (file) => { if (this.shown.has(file.path)) this.renderSoon(); }));
      try {
        const af = plugin.azurFocus;
        if (af && typeof af.onChange === "function") {
          // each picture can report a few times (size, then face); a limit keeps a misbehaving helper from looping
          this.unsubFocus = af.onChange((key) => {
            const k = String(key), n = (this.focusSeen.get(k) || 0) + 1;
            this.focusSeen.set(k, n);
            if (n <= 4 && !this.closed) this.focusSoon();
          });
        }
      } catch (e) { console.error("Lorebook Family: focus listener failed", e); }
      if (!this.file) this.follow(true);
      this.render();
      this.followCharacter(azurLinkedFocus(plugin));
    }
    async onClose() {
      this.stopLink?.();
      this.closed = true;
      this.followSoon.cancel(); this.renderSoon.cancel(); this.focusSoon.cancel(); this.yearSoon.cancel();
      try { if (typeof this.unsubFocus === "function") this.unsubFocus(); } catch (e) { console.error("Lorebook Family: focus unsubscribe failed", e); }
      this.unsubFocus = null;
      if (this.endDrag) this.endDrag();
    }
    onResize() { if (this.autoFit && this.tree) this.fit(); }
    followCharacter(path) {
      if (!path || this.isKindTree() || !azurScope(plugin.settings, this.file?.path)(path)) return;
      const file = app.vault.getAbstractFileByPath(path);
      if (!isEntryFile(file) || !azurPathVisible(path) || !isCharacterCategory(fmOf(file)?.category)) return;
      if (this.file?.path !== path) this.setFile(file, false, false, true);
    }
    follow(silent) {
      try {
        const mv = app.workspace.getActiveViewOfType(obsidian.MarkdownView), f = mv && mv.file;
        if (f && isEntryFile(f)) this.setFile(f, silent);
      } catch (e) { console.error("Lorebook Family: follow failed", e); }
    }
    setFile(f, silent, noHistory, glide) {
      if (this.file && this.file.path === f.path) return;
      if (this.file && !noHistory) { this.history.push(this.file.path); if (this.history.length > 40) this.history.shift(); }
      this.file = f;
      this.autoFit = true;
      if (!silent) this.render(glide);
    }
    goBack() {
      while (this.history.length) {
        const f = app.vault.getAbstractFileByPath(this.history.pop());
        if (f instanceof obsidian.TFile) {
          this.setFile(f, false, true);
          if (!this.isKindTree() && isCharacterCategory(fmOf(f)?.category)) azurBroadcastFocus(plugin, f.path, "family");
          return;
        }
      }
    }
    openNote(path, ev) {
      const f = app.vault.getAbstractFileByPath(path), lf = app.workspace.getLeaf(obsidian.Keymap.isModEvent(ev));
      if (!(f instanceof obsidian.TFile)) return;
      (lf === this.leaf ? app.workspace.getLeaf("tab") : lf).openFile(f).catch((e) => console.error("Lorebook Family: open failed", e));
    }
    // a person named in a note who has no note of their own
    missingNote(n) {
      if (this.dragged) { this.dragged = false; return; }
      new obsidian.Notice('There is no note for "' + n.name + '" yet. Create one with New entry in the Lorebook menu.');
    }
    // click opens the note, Ctrl/Cmd-click re-centres the tree on that person
    activate(path, ev) {
      if (this.dragged) { this.dragged = false; return; }
      const f = app.vault.getAbstractFileByPath(path);
      if (!this.isKindTree() && isEntryFile(f) && azurPathVisible(path) && isCharacterCategory(fmOf(f)?.category)) azurBroadcastFocus(plugin, path, "family");
      if ((ev.ctrlKey || ev.metaKey) && f instanceof obsidian.TFile) this.setFile(f);
      else this.openNote(path, ev);
    }
    // The drawing as a PNG in the vault, to share or print. A picture made from an svg cannot see the page's
    // stylesheet, so the svg is cloned with every style written into it, the portraits are inlined as data and
    // the fonts in use are embedded.
    async savePicture() {
      if (!this.svgEl || !this.tree || !this.file) { new obsidian.Notice("Open an entry with a family first."); return; }
      const notice = new obsidian.Notice("Drawing the " + this.kind().label.toLowerCase() + " of " + this.file.basename + "…", 0);
      let url = null;
      try {
        const L = this.tree.layout, src = this.svgEl, clone = src.cloneNode(true);
        const PROPS = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "opacity", "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "text-anchor", "visibility", "display"];
        const live = [src].concat(Array.from(src.querySelectorAll("*"))), copy = [clone].concat(Array.from(clone.querySelectorAll("*")));
        const families = new Set();
        live.forEach((el, i) => {
          const cs = getComputedStyle(el);
          copy[i].setAttribute("style", PROPS.map((p) => p + ":" + cs.getPropertyValue(p)).join(";"));
          copy[i].removeAttribute("class"); copy[i].removeAttribute("tabindex");
          if (el.tagName.toLowerCase() === "text") cs.getPropertyValue("font-family").split(",").forEach((f) => families.add(f.replace(/["']/g, "").trim().toLowerCase()));
        });
        clone.querySelectorAll("title").forEach((t) => t.remove());
        const dataUrl = async (href) => {
          const blob = await (await fetch(href)).blob();
          return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
        };
        for (const img of Array.from(clone.querySelectorAll("image"))) {
          const href = img.getAttribute("href");
          if (href && !/^data:/.test(href)) { try { img.setAttribute("href", await dataUrl(href)); } catch (e) { img.remove(); } }
        }
        let fonts = "";
        for (const sheet of Array.from(document.styleSheets)) {
          let rules; try { rules = Array.from(sheet.cssRules); } catch (e) { continue; }
          for (const r of rules) {
            if (r.type !== CSSRule.FONT_FACE_RULE || !families.has(r.style.getPropertyValue("font-family").replace(/["']/g, "").trim().toLowerCase())) continue;
            let css = r.cssText;
            const urls = Array.from(new Set(Array.from(css.matchAll(/url\(["']?([^"')]+)["']?\)/g)).map((m) => m[1]))).filter((u) => !/^data:/.test(u));
            for (const u of urls) { try { css = css.split(u).join(await dataUrl(new URL(u, sheet.href || document.baseURI).href)); } catch (e) { /* the face stays as it was */ } }
            fonts += css + "\n";
          }
        }
        let bg = getComputedStyle(this.canvasEl).backgroundColor;
        if (!bg || bg === "transparent" || /rgba\(.*,\s*0\)$/.test(bg)) bg = (getComputedStyle(document.body).getPropertyValue("--az-paper") || "").trim() || "#eedfb4";
        clone.setAttribute("width", String(L.width)); clone.setAttribute("height", String(L.height));
        clone.removeAttribute("style"); clone.removeAttribute("role"); clone.removeAttribute("aria-label");
        const back = document.createElementNS(NS, "rect");
        [["width", L.width], ["height", L.height], ["fill", bg]].forEach(([k, v]) => back.setAttribute(k, String(v)));
        clone.insertBefore(back, clone.firstChild);
        if (fonts) { const st = document.createElementNS(NS, "style"); st.textContent = fonts; clone.insertBefore(st, clone.firstChild); }
        url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" }));
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("The browser could not draw the tree")); img.src = url; });
        const k = Math.min(2, 8000 / Math.max(L.width, L.height)), canvas = document.createElement("canvas");
        canvas.width = Math.round(L.width * k); canvas.height = Math.round(L.height * k);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
        if (!blob) throw new Error("The browser could not make the picture");
        const ex = (Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : []).filter(Boolean).map((p) => String(p).replace(/\/+$/, ""));
        const folder = ex.find((p) => this.file.path.startsWith(p + "/")) || azurOutputFolder(plugin.settings, "folioFolder", "Folios");
        if (!app.vault.getAbstractFileByPath(folder)) { try { await app.vault.createFolder(folder); } catch (e) { /* already there */ } }
        const base = this.file.basename + " " + this.kind().label.toLowerCase() + (this.mode === "lineage" ? "" : " (" + this.mode + ")");
        let path = folder + "/" + base + ".png";
        for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = folder + "/" + base + " " + i + ".png";
        const made = await app.vault.createBinary(path, await blob.arrayBuffer());
        let copied = false;
        try { if (navigator.clipboard && window.ClipboardItem) { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); copied = true; } } catch (e) { copied = false; }
        notice.hide();
        new obsidian.Notice("Saved " + made.path + (copied ? " and copied it to the clipboard." : "."));
      } catch (e) {
        notice.hide();
        console.error("Lorebook Family: save picture failed", e);
        new obsidian.Notice("Could not save the picture: " + (e && e.message ? e.message : e));
      } finally { if (url) URL.revokeObjectURL(url); }
    }
    // zoom and pan: the viewBox stays fixed, only the pixel size of the svg changes
    applySize() {
      if (!this.svgEl || !this.tree) return;
      this.svgEl.setAttribute("width", String(Math.round(this.tree.layout.width * this.scale)));
      this.svgEl.setAttribute("height", String(Math.round(this.tree.layout.height * this.scale)));
    }
    fit() {
      const c = this.canvasEl;
      if (!c || !this.tree || !c.clientWidth || !c.clientHeight) return;
      const L = this.tree.layout;
      this.scale = Math.max(document.body.classList.contains("is-phone") ? 0.5 : 0.15, Math.min(1, (c.clientWidth - 16) / L.width, (c.clientHeight - 16) / L.height)); this.applySize();
    }
    centerFocus(glide = false) {
      const c = this.canvasEl, b = this.tree && this.file && this.tree.layout.nodes.get(this.file.path);
      if (!c || !b) return;
      const left = Math.max(0, (b.x + b.w / 2) * this.scale - c.clientWidth / 2);
      const top = Math.max(0, (b.y + b.h / 2) * this.scale - c.clientHeight / 2);
      if (glide && azurMotionOn(c)) c.scrollTo({ left, top, behavior: "smooth" });
      else { c.scrollLeft = left; c.scrollTop = top; }
    }
    // zoom by a factor, keeping the point under (clientX, clientY) where it is
    zoomAt(factor, clientX, clientY) {
      if (!this.tree || !this.canvasEl) return;
      const c = this.canvasEl, old = this.scale, r = c.getBoundingClientRect();
      const px = clientX - r.left, py = clientY - r.top;
      const ux = (c.scrollLeft + px) / old, uy = (c.scrollTop + py) / old;
      this.scale = Math.max(0.15, Math.min(3, old * factor));
      this.autoFit = false; this.applySize();
      c.scrollLeft = ux * this.scale - px; c.scrollTop = uy * this.scale - py;
    }
    zoomStep(factor) {
      const r = this.canvasEl.getBoundingClientRect();
      this.zoomAt(factor, r.left + r.width / 2, r.top + r.height / 2);
    }
    onWheel(ev) {
      if (!(ev.ctrlKey || ev.metaKey) || !this.tree) return;
      ev.preventDefault();
      this.zoomAt(Math.exp(-ev.deltaY * 0.0015), ev.clientX, ev.clientY);
    }
    onDown(ev) {
      if (ev.button !== 0) return;
      const c = this.canvasEl, s = { x: ev.clientX, y: ev.clientY, l: c.scrollLeft, t: c.scrollTop };
      this.dragged = false;
      const move = (e) => {
        if (!this.dragged && Math.abs(e.clientX - s.x) + Math.abs(e.clientY - s.y) < 4) return;
        this.dragged = true;
        c.addClass("is-dragging");
        c.scrollLeft = s.l - (e.clientX - s.x); c.scrollTop = s.t - (e.clientY - s.y);
      };
      const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); c.removeClass("is-dragging"); this.endDrag = null; };
      this.endDrag = up;
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    }
    updateToolbar() {
      this.backBtn.disabled = !this.history.length;
      this.titleEl.setText(this.file ? this.file.basename : "");
      const pressed = (b, on) => { b.classList.toggle("is-on", on); b.setAttribute("aria-pressed", String(on)); };
      const kd = this.kind(), words = isKindTree(kd) ? MODE_WORDS.kind : MODE_WORDS.family;
      const sig = this.kinds().map((k) => k.id + ":" + k.label).join("|");
      if (this.kindSel && this.kindSig !== sig) {
        this.kindSel.empty();
        this.kinds().forEach((k) => this.kindSel.createEl("option", { value: k.id, text: k.label }));
        this.kindSig = sig;
      }
      if (this.kindSel) this.kindSel.value = kd.id;
      if (this.kindSeg && this.kindSigSeg !== sig) {
        this.kindSeg.empty();
        this.kindBtns = {};
        this.kinds().forEach((k) => {
          const b = this.kindSeg.createEl("button", { cls: "azur-family-btn", text: k.label });
          b.addEventListener("click", () => {
            this.setKind(k.id);
            try { app.workspace.requestSaveLayout(); } catch (e) { /* the kind is kept for this session */ }
          });
          this.kindBtns[k.id] = b;
        });
        this.kindSigSeg = sig;
      }
      for (const id in this.kindBtns || {}) pressed(this.kindBtns[id], id === kd.id);
      for (const k in this.modeBtns) { pressed(this.modeBtns[k], this.mode === k); this.modeBtns[k].setText(words[k]); }
      this.kinBtn.toggleClass("is-hidden", isKindTree(kd));
      pressed(this.kinBtn, this.showKin);
      if (this.headerLabel !== kd.label) {
        this.headerLabel = kd.label;
        try { if (this.leaf && typeof this.leaf.updateHeader === "function") this.leaf.updateHeader(); } catch (e) { /* the tab keeps its old name */ }
      }
      if (this.legendBtn) pressed(this.legendBtn, this.legend);
    }
    // the legend: a small sample of every kind of line, top right of the drawing area
    updateLegend() {
      try {
        const el = this.legendEl;
        if (!el) return;
        el.empty();
        if (!this.legend) return;
        el.createDiv({ cls: "azur-family-legend-title", text: this.isKindTree() ? "Lines" : "Lines and symbols" });
        // another kind of tree has one kind of line: the superior to the one below, named by the kind's word
        const rows = this.isKindTree() ? [["parent", capFirst(this.kind().downWord)]] : [["marriage", "Marriage"], ["partner", "Partners"], ["lover", "Lovers"], ["death", "Ended by death"], ["parent", "Parent to child"]];
        if (!this.isKindTree()) {
          // adopted, step and foster lines are listed only when the drawing has one
          const bonds = new Set(((this.tree && this.tree.layout && this.tree.layout.edges) || []).filter((e) => e.bond).map((e) => e.bond));
          [["adopted", "Adopted"], ["step", "Stepchild"], ["foster", "Foster child"]].forEach(([k, t]) => { if (bonds.has(k)) rows.push([k, t]); });
          if (this.showKin) rows.push(["kin", "Kin"]);
          rows.push(["deceased", "Deceased"]);
        }
        rows.forEach(([k, t]) => {
          const row = el.createDiv({ cls: "azur-family-legend-row" });
          const s = svg(row, "svg", { class: "azur-family-legend-icon", width: 52, height: 16, viewBox: "0 0 52 16" });
          if (k === "deceased") {
            deceasedMark(s, 26, 8);
          } else if (k === "marriage" || k === "death") {
            svg(s, "path", { class: "azur-family-edge is-couple is-marriage", d: "M2 8 H50" });
            svg(s, "path", { class: "azur-family-edge-core", d: "M2 8 H50" });
            glyph(svg(s, "g", { transform: "translate(" + (k === "death" ? 20 : 26) + " 8)" }), "marriage");
            if (k === "death") svg(s, "path", { class: "azur-family-break", d: "M33 13 L37 3" });
          } else if (k === "partner") {
            svg(s, "path", { class: "azur-family-edge is-couple is-partner", d: "M2 8 H50" });
            glyph(svg(s, "g", { transform: "translate(26 8)" }), "partner");
          } else if (k === "lover") {
            svg(s, "path", { class: "azur-family-edge is-couple is-lover", d: "M2 8 H50" });
            glyph(svg(s, "g", { transform: "translate(26 8)" }), "lover");
          } else if (k === "parent" || k === "adopted" || k === "step" || k === "foster") {
            svg(s, "path", { class: "azur-family-edge is-leg" + (k === "parent" ? "" : " is-bond is-" + k), d: "M26 1 V10" });
            svg(s, "path", { class: "azur-family-arrow", d: "M22.5 9 L29.5 9 L26 15 Z" });
          } else svg(s, "path", { class: "azur-family-edge is-kin", d: "M2 8 H50" });
          row.createSpan({ cls: "azur-family-legend-name", text: t });
        });
      } catch (e) { console.error("Lorebook Family: legend failed", e); }
    }
    message(h, paras, example) {
      const e = this.canvasEl.createDiv({ cls: "azur-family-empty azur-ui-empty" });
      e.createEl("h3", { text: h });
      paras.forEach((t) => e.createEl("p", { text: t }));
      if (example) e.createEl("pre", { text: example });
    }
    render(glide = false) {
      try {
        const c = this.canvasEl;
        if (!c) return;
        const keepL = c.scrollLeft, keepT = c.scrollTop; this.updateToolbar(); this.updateLegend();
        c.empty(); this.footEl.empty();
        this.svgEl = this.tree = null;
        this.shown = new Set(this.file ? [this.file.path] : []);
        const kd = this.isKindTree() ? this.kind() : null;
        if (!this.file) return this.message("No entry selected", [kd ? "Open an entry and its " + kd.label.toLowerCase() + " appears here." : "Open a character entry and its family tree appears here."]);
        const t = computeTree(collectEntries(this.file.path), this.file.path, this.mode, this.showKin, kd, {
          year: this.relationshipYear,
          resolvePath: (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path,
        });
        this.drawProblems(t.problems);
        if (t.empty && kd) return this.kindMessage(kd);
        if (t.graph.future?.has(this.file.path)) {
          return this.message(this.file.basename + " has yet to be born in " + this.relationshipYear, ["Choose a later year or clear the year field."]);
        }
        if (t.empty && this.relationshipYear !== null) {
          return this.message("No family ties to show in " + this.relationshipYear, ["Choose another year or clear the year field to see the full family tree."]);
        }
        if (t.empty && (this.mode === "ancestors" || this.mode === "descendants")) {
          return this.message("No " + this.mode + " recorded for " + this.file.basename, ["Try Lineage or Whole family, or add " + (this.mode === "ancestors" ? "parents" : "children") + " to this entry."]);
        }
        if (t.empty) {
          return this.message("No family recorded for " + this.file.basename, [
            "Add the properties parents, children, spouses, partners or lovers to this entry. Each one is a list of links.",
            "Links work both ways: listing a parent here is enough, the parent need not list this entry back. Use family for other kin, shown with the Show kin button. The dates of a marriage and adopted, step or foster ties are set in Edit this entry; they are kept in the tie_details property.",
          ], "parents:\n  - \"[[Yaroslav]]\"\n  - \"[[Ingigerd]]\"\nspouses:\n  - \"[[Elisaveta]]\"\nchildren:\n  - \"[[Vsevolod]]\"");
        }
        this.tree = t; this.shown = new Set(t.layout.nodes.keys()); this.draw(t); this.updateLegend();
        if (this.autoFit) { this.fit(); this.centerFocus(glide); }
        else { this.applySize(); c.scrollLeft = keepL; c.scrollTop = keepT; }
      } catch (e) { console.error("Lorebook Family: render failed", e); }
    }
    // nothing recorded in a tree kind: say which properties the view reads and which way they point
    kindMessage(kd) {
      const f = this.file.basename, lc = kd.label.toLowerCase(), all = kd.downKeys.concat(kd.upKeys);
      if (this.mode === "ancestors" || this.mode === "descendants") {
        return this.message("Nobody " + (this.mode === "ancestors" ? "above " : "below ") + f + " in the " + lc, ["Try Line or Whole tree, or add " + all.join(", ") + " to this entry or another."]);
      }
      const paras = ["This view reads " + all.join(", ") + ". Each is a list of links."];
      if (kd.downKeys.length) paras.push("A note listed under " + kd.downKeys.join(" or ") + " is below the entry that lists it: the entry " + kd.downWord + " it.");
      if (kd.upKeys.length) paras.push("A note listed under " + kd.upKeys.join(" or ") + " is above the entry that lists it: it " + kd.downWord + " the entry.");
      paras.push("Links work both ways: naming a note on either side is enough. Any entry can be the focus, a faction as well as a character.");
      return this.message("Nothing recorded for " + f + " in the " + lc, paras, all[0] + ":\n  - \"[[Name]]\"");
    }
    drawProblems(list) {
      if (!list || !list.length) return;
      this.footEl.createDiv({ cls: "azur-family-foot-title", text: "Notes on the data" });
      const ul = this.footEl.createEl("ul");
      list.slice(0, 6).concat(list.length > 6 ? ["and " + (list.length - 6) + " more"] : []).forEach((m) => ul.createEl("li", { text: m }));
    }
    draw(t) {
      const L = t.layout, focus = this.file.path;
      const el = this.svgEl = svg(this.canvasEl, "svg", { class: "azur-family-svg", viewBox: "0 0 " + L.width + " " + L.height, role: "group", "aria-label": this.kind().label + " of " + this.file.basename });
      // a round clip in the portrait's own coordinates, used only by the Atlas look (through --lb2-clip on the picture)
      const clip = svg(svg(el, "defs"), "clipPath", { id: "azur-family-round-clip" });
      svg(clip, "circle", { cx: 18, cy: 18, r: 18 });
      const eg = svg(el, "g", { class: "azur-family-edges" });
      L.edges.forEach((e) => { try { this.edge(eg, e, t.graph); } catch (err) { console.error("Lorebook Family: line failed", err); } });
      const cg = svg(el, "g", { class: "azur-family-cards" });
      const ctx = { up: walk(t.graph, [focus], (x) => x.parents), down: walk(t.graph, [focus], (x) => x.children) };
      Array.from(L.nodes.keys()).sort((a, b) => L.nodes.get(a).y - L.nodes.get(b).y || L.nodes.get(a).x - L.nodes.get(b).x)
        .forEach((p) => {
          try {
            const rel = relationOf(t.graph, focus, p, ctx), isKind = !!t.graph.kind;
            this.card(cg, t.graph.nodes.get(p), L.nodes.get(p), focus, isKind ? kindRelation(t.graph, focus, p, rel) : rel, isKind ? [] : halfSiblings(t.graph, p, this.shown).map((q) => t.graph.nodes.get(q).name));
          }
          catch (err) { console.error("Lorebook Family: card failed", err); }
        });
      // signs on the bars go above the lines and below the cards
      const mg = svg(el, "g", { class: "azur-family-marks" });
      L.edges.forEach((e) => { try { if (e.kind === "couple") this.mark(mg, e, t.graph); } catch (err) { console.error("Lorebook Family: mark failed", err); } });
    }
    // one line, with its tooltip in words and a wider invisible path so it is easy to hover
    edge(parent, e, graph) {
      const d = pathD(e.pts), gr = svg(parent, "g", { class: "azur-family-edgeg" });
      svg(gr, "title", {}, describeEdge(graph, e));
      if (e.kind === "couple") {
        const k = e.u && (e.u.kind === "partner" || e.u.kind === "lover") ? e.u.kind : "marriage";
        svg(gr, "path", { class: "azur-family-edge is-couple is-" + k + " is-" + (e.style || "line"), d });
        if (k === "marriage") svg(gr, "path", { class: "azur-family-edge-core", d });
      } else svg(gr, "path", { class: "azur-family-edge is-" + e.kind + (e.bond ? " is-bond is-" + e.bond : "") + (e.conflict ? " is-conflict" : ""), d });
      if (e.kind === "leg") {
        const [x, y] = e.pts.at(-1);
        if (y - e.pts.at(-2)[1] > 9) svg(gr, "path", { class: "azur-family-arrow" + (e.conflict ? " is-conflict" : ""), d: "M" + (x - 3.5) + " " + (y - 7) + " L" + (x + 3.5) + " " + (y - 7) + " L" + x + " " + y + " Z" });
      }
      svg(gr, "path", { class: "azur-family-hit", d });
    }
    // the ring or dot at the middle of a bar, the numerals of later marriages, the years and the break mark of a death
    mark(parent, e, graph) {
      const u = e.u, kind = u && (u.kind === "partner" || u.kind === "lover") ? u.kind : "marriage", [mx, my] = e.mid;
      const gm = svg(parent, "g", { class: "azur-family-mark", transform: "translate(" + mx + " " + my + ")" });
      svg(gm, "title", {}, describeEdge(graph, e));
      const bracket = e.style === "bracket", left = (bracket ? e.pts[1][0] : e.pts[0][0]) - mx, right = (bracket ? e.pts[2][0] : e.pts[1][0]) - mx;
      if (u && u.endKind === "death") svg(gm, "path", { class: "azur-family-break", d: "M9.5 6 L13.5 -6" });
      // Lorebook v2 draws the same sign larger (rings, a dot, a heart); the legend names them
      if (v2On()) glyph(svg(gm, "g", { class: "azur-family-glyph" }), kind); else glyph(gm, kind);
      const lines = unionYears(u);
      if (lines.length) {
        if (bracket) svg(gm, "text", { class: "azur-family-years", x: 12, y: -4 }, lines.join(" "));
        else lines.forEach((l, i) => svg(gm, "text", { class: "azur-family-years", x: 0, y: (v2On() ? -14 : -9) - (lines.length - 1 - i) * (v2On() ? 12 : 9), "text-anchor": "middle" }, l));
      }
      const box = (n, cx) => {
        const txt = roman(n), bw = Math.max(11, 3.3 * txt.length + 5);
        svg(gm, "rect", { class: "azur-family-ord-box", x: cx - bw / 2, y: -5.5, width: bw, height: 11 });
        svg(gm, "text", { class: "azur-family-ord", x: cx, y: 2.6, "text-anchor": "middle" }, txt);
        return bw;
      };
      if (u && u.ordL) box(u.ordL, left + 5 + Math.max(11, 3.3 * roman(u.ordL).length + 5) / 2);
      if (u && u.ordR) box(u.ordR, right - 5 - Math.max(11, 3.3 * roman(u.ordR).length + 5) / 2);
    }
    coverUrl(n) {
      const cover = flat(n.fm.cover_image)[0], dest = cover && app.metadataCache.getFirstLinkpathDest(linkTarget(cover), n.path);
      return dest ? app.vault.getResourcePath(dest) : null;
    }
    // The portrait is a nested svg that clips the picture. With a known size the picture is placed so the
    // face sits near the middle of the square; without it the top of a tall picture is kept. Measuring
    // the picture is asked for once per drawing and never waited for.
    portrait(g, n, box, src) {
      const inner = svg(g, "svg", box), af = plugin.azurFocus;
      inner.style.setProperty("--lb2-clip", "url(#azur-family-round-clip)");
      let placed = false;
      try {
        const sz = af && typeof af.size === "function" ? af.size(n.fm, n.path) : null;
        if (sz && sz.w > 0 && sz.h > 0 && typeof af.crop === "function") {
          const c = af.crop(sz.w, sz.h, box.width, box.height, af.get(n.fm, n.path));
          svg(inner, "image", { href: src, x: c.x, y: c.y, width: c.w, height: c.h, preserveAspectRatio: "none" });
          placed = true;
        }
      } catch (e) { console.error("Lorebook Family: portrait focus failed", e); }
      if (!placed) svg(inner, "image", { href: src, width: "100%", height: "100%", preserveAspectRatio: "xMidYMin slice" });
      try {
        if (af && typeof af.ensure === "function") Promise.resolve(af.ensure(n.fm, n.path)).catch((e) => console.error("Lorebook Family: focus ensure failed", e));
      } catch (e) { console.error("Lorebook Family: focus ensure failed", e); }
    }
    card(parent, n, b, focus, rel, half) {
      const kind = this.tree && this.tree.graph.kind;
      const isFocus = n.path === focus, dates = dateLabel(n.fm, kind), src = this.coverUrl(n);
      const deceased = !isKindTree(kind) && !n.missing && deceasedInYear(n.fm, this.relationshipYear);
      const mutedPortrait = isKindTree(kind) ? flat(n.fm.end).length : deceased;
      const g = svg(parent, "g", {
        class: "azur-family-card" + (isFocus ? " is-focus" : "") + (b.kin ? " is-kin" : "") + (n.missing ? " is-missing" : "") + (mutedPortrait ? " is-dead" : ""),
        transform: "translate(" + b.x + " " + b.y + ")", tabindex: "0", role: "link", "aria-label": [n.name, rel, deceased ? "Deceased" : ""].filter(Boolean).join(", "),
      });
      svg(g, "title", {}, [n.name + (rel && !isFocus ? ": " + rel : ""), n.missing ? "No note yet" : "", half && half.length ? "Half-sibling of " + half.join(", ") : "", dateLabel(n.fm, kind, true), deceased ? "Deceased" : flat(n.fm.status)[0] || ""].filter(Boolean).join("\n"));
      svg(g, "rect", { class: "azur-family-card-bg", width: b.w, height: b.h });
      if (isFocus) svg(g, "rect", { class: "azur-family-card-inner", x: 3, y: 3, width: b.w - 6, height: b.h - 6 });
      const box = { x: 9, y: 8, width: 36, height: 36 };
      if (src) this.portrait(g, n, box, src);
      else {
        svg(g, "rect", Object.assign({ class: "azur-family-portrait-bg" }, box));
        svg(g, "text", { class: "azur-family-initial", x: 27, y: 33, "text-anchor": "middle" }, (n.name.trim()[0] || "?").toUpperCase());
      }
      svg(g, "rect", Object.assign({ class: "azur-family-portrait-edge" }, box));
      if (deceased) deceasedMark(g, 39, 38);
      const lines = wrapName(n.name, 11, 2);
      lines.forEach((l, i) => svg(g, "text", { class: "azur-family-name", x: 52, y: (lines.length > 1 ? 21 : 29) + i * 13 }, l));
      if (dates || n.missing) {
        svg(g, "line", { class: "azur-family-rule", x1: 9, x2: b.w - 9, y1: 49, y2: 49 });
        svg(g, "text", { class: "azur-family-dates" + (n.missing ? " azur-family-missing-label" : ""), x: b.w / 2, y: 59, "text-anchor": "middle" }, n.missing ? "no note yet" : dates);
      }
      const go = (ev) => (n.missing ? this.missingNote(n) : this.activate(n.path, ev));
      g.addEventListener("click", go);
      g.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); go(ev); } });
    }
  }
  return { FamilyView, isEntryFile };
}

// ---------- plugin hook ----------

function azurFamily(plugin) {
  try {
    if (plugin.settings && plugin.settings.familyTree === false) return;
    const { FamilyView, isEntryFile } = defineView(plugin);
    plugin.registerView(VIEW_TYPE, (leaf) => new FamilyView(leaf));
    const open = async (file, side, kind) => {
      try {
        const ws = plugin.app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        // One view, two places: a full tab (the default) or the right side panel.
        // Asking for the other place moves the view there.
        const inSide = !!leaf && typeof leaf.getRoot === "function" && leaf.getRoot() === ws.rightSplit;
        if (leaf && !!side !== inSide) { leaf.detach(); leaf = null; }
        if (!leaf) {
          leaf = (side ? ws.getRightLeaf(false) : null) || ws.getLeaf("tab");
          await leaf.setViewState({ type: VIEW_TYPE, active: true, state: Object.assign(file ? { path: file.path } : {}, kind ? { kind } : {}) });
        } else if (leaf.view && typeof leaf.view.showKind === "function") leaf.view.showKind(kind, file);
        else {
          // A tab restored from the last session is not loaded yet and has no view methods: load it with the state asked for.
          await leaf.setViewState({ type: VIEW_TYPE, active: true, state: Object.assign(file ? { path: file.path } : {}, kind ? { kind } : {}) });
        }
        ws.revealLeaf(leaf);
      } catch (e) { console.error("Lorebook Family: open failed", e); }
    };
    plugin.addCommand({ id: "open-family-tree", name: "Open family tree",
      callback: () => { const f = plugin.app.workspace.getActiveFile(); open(f && isEntryFile(f) ? f : null, false, "family"); } });
    plugin.addCommand({ id: "open-family-tree-side", name: "Open family tree in the side panel",
      callback: () => { const f = plugin.app.workspace.getActiveFile(); open(f && isEntryFile(f) ? f : null, true, "family"); } });
    // the same view for the other hierarchies: chain of command, membership, mentorship
    [["open-command-tree", "Open chain of command", "command"], ["open-membership-tree", "Open membership tree", "membership"], ["open-mentorship-tree", "Open mentorship tree", "mentorship"]].forEach(([id, name, kind]) => {
      plugin.addCommand({ id, name, callback: () => { const f = plugin.app.workspace.getActiveFile(); open(f && isEntryFile(f) ? f : null, false, kind); } });
    });
    plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
      try {
        if (isEntryFile(file)) {
          menu.addItem((item) => item.setTitle("Family tree").setIcon("git-branch").onClick(() => open(file)));
          menu.addItem((item) => item.setTitle("Family tree in side panel").setIcon("panel-right").onClick(() => open(file, true)));
        }
      } catch (e) { console.error("Lorebook Family: menu failed", e); }
    }));
  } catch (e) { console.error("Lorebook Family: init failed", e); }
}
azurFamily.helpers = { buildFamilyGraph, computeTree, familyComponent, findCycles, findProblems, layoutTree, relationOf, parseMarriageText, parseBond, bondOf, tieSplit: azurTieSplit, tieNorm: azurTieNorm, tieDetails: azurTieDetails, tieFor: azurTieFor, tieStrings: azurTieStrings, tieYaml: azurTieYaml, tieBond: azurTieBond, orderPartners, layoutMarriages, halfSiblings, buildKindGraph, treeKinds, treeKindById, TREE_KINDS, kindRelation, describeEdge };
return azurFamily;
})();

module.exports = {
  azurFamily,
};
