"use strict";

const { DIPLOMACY_CATEGORIES } = require("./diplomacy-entry");
const { readSummary } = require("./note-text");

// ---------- How finished is the world: what each entry still lacks ----------
// Pure. It reads entries that were already collected (so privacy was applied by the caller, and applied again here
// through isVisible) and never writes. An entry is "complete" when everything on its short checklist is there. The
// checklist is not the whole entry schema: only a small set of key fields counts, and a field that the schema of the
// entry's category does not have is not asked for, so an optional or unknown field is never missing.

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined || v === "" ? [] : [String(v)]);
const has = (v) => flat(v).some((x) => x.trim() && x.trim() !== "[]");
const noExt = (s) => String(s).replace(/\.md$/i, "");
const tail = (s) => String(s).split("/").pop();
const low = (s) => String(s === undefined || s === null ? "" : s).trim().toLowerCase();

// The kinds the board shows. "other" holds the rest of the entries (species, concepts, events, languages, ...).
const KINDS = [
  { id: "person", label: "Characters", one: "Character" },
  { id: "place", label: "Places", one: "Place" },
  { id: "faction", label: "Factions", one: "Faction" },
  { id: "item", label: "Items", one: "Item" },
  { id: "other", label: "Other entries", one: "Entry" },
];
const KIND_BY_ID = Object.fromEntries(KINDS.map((k, i) => [k.id, { ...k, order: i }]));
const EVENT_CATEGORY = /^(?:historical )?event$/i;
const RECORD_CATEGORIES = new Set(DIPLOMACY_CATEGORIES.map(low));

// The kind of an entry, or null for an entry that is not counted: the records that the plugin writes for treaties,
// memberships and transfers, and the words of a dictionary (they are not pages that the author writes by hand).
function kindOf(type, category) {
  const t = low(type), c = low(category);
  if (RECORD_CATEGORIES.has(c) || c === "word") return null;
  if (t === "location") return "place";
  if (c === "character") return "person";
  if (c === "faction" || c === "house") return "faction";
  if (c === "item") return "item";
  return "other";
}

// The checklist. One row is one question about an entry.
//   kinds / except: where it applies (except lists categories, lower case)
//   field: a property of the entry schema; the row applies only when the category has it (the picture and the
//          summary have no field: they apply everywhere unless `except` says otherwise)
//   focus: what the entry editor should focus when the author presses "Fill in" (a property key, "cover_image",
//          "summary" or "relationships")
//   derived: true when the answer comes from other entries, so it cannot be filled in on this one
//   test: (entry, ctx) -> true when the entry has it
const CHECKLIST = [
  { id: "picture", label: "Picture", labels: { person: "Portrait", faction: "Crest" }, kinds: ["person", "place", "faction", "item", "other"], except: ["event", "historical event"], focus: "cover_image", test: (e) => has(e.fm.cover_image) },
  { id: "summary", label: "Summary", kinds: ["person", "place", "faction", "item", "other"], focus: "summary", test: (e) => !!String(readSummary(String(e.body || ""))).trim() },
  { id: "born", label: "Born", kinds: ["person"], field: "start", focus: "start", test: (e) => has(e.fm.start) },
  { id: "faction", label: "Faction", kinds: ["person"], field: "members", focus: "members", test: (e, c) => has(e.fm.members) || c.linked(e, "members") },
  { id: "ties", label: "Two ties or more", kinds: ["person"], field: "friends", focus: "relationships", test: (e, c) => c.degree(e) >= 2 },
  { id: "home", label: "Home", kinds: ["person"], field: "associated_locations", focus: "associated_locations", test: (e) => has(e.fm.associated_locations) },
  { id: "inside", label: "Inside which place", kinds: ["place"], except: ["kingdom"], field: "part_of", focus: "part_of", test: (e) => has(e.fm.part_of) },
  { id: "residents", label: "Who lives here", kinds: ["place"], derived: true, hint: "Written on a character, under Associated locations.", test: (e, c) => c.inbound(e, "associated_locations", "person") },
  { id: "head", label: "Leader", kinds: ["faction"], only: ["house"], field: "house_head", focus: "house_head", test: (e) => has(e.fm.house_head) },
  { id: "members", label: "Members", kinds: ["faction"], field: "members", focus: "members", test: (e, c) => has(e.fm.members) || c.linked(e, "members") },
  { id: "owner", label: "Owner", kinds: ["item"], field: "owners", focus: "owners", test: (e, c) => has(e.fm.owners) || c.inbound(e, "items", "person") },
  { id: "when", label: "When", kinds: ["other"], only: ["event", "historical event"], field: "start", focus: "start", test: (e) => has(e.fm.start) },
  { id: "took-part", label: "Who took part", kinds: ["other"], only: ["event", "historical event"], field: "participants", focus: "participants", test: (e) => has(e.fm.participants) },
  { id: "events", label: "Dated events", kinds: ["person", "place"], derived: true, hint: "Written on an event, with a start date.", test: (e, c) => c.events(e) > 0 },
];

// ---------- links between the entries (for the rows that look at other entries) ----------

function linkTargets(value) {
  const out = [];
  for (const s of flat(value)) {
    const re = /!?\[\[([^\]]*)\]\]/g;
    let m;
    while ((m = re.exec(s))) {
      const t = noExt(m[1].split("|")[0].split("#")[0].trim()).toLowerCase();
      if (t) out.push(t);
    }
  }
  return out;
}

// entries: the entries to look at. relKeys: the property names that hold ties. Returns the questions that the
// checklist asks about other entries. Only the given entries are looked at, so a hidden entry that the caller left
// out never counts as a tie, a resident or an event.
function buildContext(entries, relKeys) {
  const list = Array.isArray(entries) ? entries : [];
  const keys = new Set(Array.isArray(relKeys) ? relKeys : []);
  const byPath = new Map(), byBase = new Map(), kinds = new Map();
  for (const e of list) {
    byPath.set(noExt(e.path).toLowerCase(), e.path);
    const b = tail(noExt(e.path)).toLowerCase(), n = low(e.name);
    if (!byBase.has(b)) byBase.set(b, e.path);
    if (n && !byBase.has(n)) byBase.set(n, e.path);
    kinds.set(e.path, kindOf(e.type, e.category));
  }
  const resolve = (t) => byPath.get(t) || (t.includes("/") && byBase.get(tail(t))) || byBase.get(t) || null;
  const edges = [];       // { from, to, key }
  const near = new Map(), eventsOf = new Map();
  for (const e of list) near.set(e.path, new Set());
  for (const e of list) {
    const fm = e.fm || {};
    const isEvent = (low(e.type) === "history" || EVENT_CATEGORY.test(String(e.category || ""))) && has(fm.start);
    for (const key of Object.keys(fm)) {
      for (const t of linkTargets(fm[key])) {
        const to = resolve(t);
        if (!to || to === e.path) continue;
        edges.push({ from: e.path, to, key });
        if (keys.has(key)) { near.get(e.path).add(to); near.get(to).add(e.path); }
        if (isEvent) { let s = eventsOf.get(to); if (!s) eventsOf.set(to, (s = new Set())); s.add(e.path); }
      }
    }
  }
  const into = new Map(), outOf = new Map();
  for (const x of edges) {
    (into.get(x.to) || into.set(x.to, []).get(x.to)).push(x);
    (outOf.get(x.from) || outOf.set(x.from, []).get(x.from)).push(x);
  }
  return {
    degree: (e) => (near.get(e.path) ? near.get(e.path).size : 0),
    events: (e) => (eventsOf.get(e.path) ? eventsOf.get(e.path).size : 0),
    // another entry names this one under `key` (from an entry of kind `kind`, when given)
    inbound: (e, key, kind) => (into.get(e.path) || []).some((x) => x.key === key && (!kind || kinds.get(x.from) === kind)),
    // a link under `key` joins this entry to another one, in either direction
    linked: (e, key) => (into.get(e.path) || []).some((x) => x.key === key) || (outOf.get(e.path) || []).some((x) => x.key === key),
  };
}

// ---------- the question ----------

const EMPTY_CTX = { degree: () => 0, events: () => 0, inbound: () => false, linked: () => false };

function schemaKeys(schema, type, category) {
  const t = schema && schema.types && schema.types[type];
  if (!t) return null;
  const cat = t.categories && t.categories[category];
  return new Set([...(t.common || []), ...((cat && cat.fields) || [])].map((f) => f.key));
}

// completeness(entry, schema [, ctx [, checklist]]): { kind, total, done, pct, complete, items, missing } for one
// entry {path, name, type, category, fm, body}, or null when the entry is not counted (see kindOf). `schema` is the
// entry schema (azurEntrySchema): a row that names a field is asked only when the entry's category has that field.
// `ctx` comes from buildContext; without it the rows that look at other entries read as missing.
function completeness(entry, schema, ctx, checklist) {
  const e = { ...entry, fm: (entry && entry.fm) || {} };
  const kind = kindOf(e.type, e.category);
  if (!kind) return null;
  const c = ctx || EMPTY_CTX, cat = low(e.category);
  const fields = schemaKeys(schema, e.type, e.category);
  const items = [];
  for (const row of checklist || CHECKLIST) {
    if (!row.kinds.includes(kind)) continue;
    if (row.except && row.except.includes(cat)) continue;
    if (row.only && !row.only.includes(cat)) continue;
    // a schema that is unknown for this entry asks for nothing that depends on a field
    if (row.field && !(fields && fields.has(row.field))) continue;
    items.push({
      id: row.id, label: (row.labels && row.labels[kind]) || row.label, focus: row.focus || "", derived: !!row.derived, hint: row.hint || "",
      present: !!row.test(e, c),
    });
  }
  const done = items.filter((i) => i.present).length, total = items.length;
  return { kind, total, done, pct: total ? Math.round((100 * done) / total) : 100, complete: done === total, items, missing: items.filter((i) => !i.present) };
}

// ---------- the whole world ----------

const average = (list) => (list.length ? Math.round(list.reduce((n, r) => n + r.pct, 0) / list.length) : 0);
const byName = (a, b) => String(a.name).localeCompare(String(b.name)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

// opts: { relKeys, isVisible(entry) }. Every entry that isVisible refuses is left out of the counts, the ties, the
// lists, everything. Returns { entries: [row], world: {entries, complete, pct}, kinds: [{id, label, entries, complete, pct}] }
// where a row is the result of completeness plus the path, name, category and the position the entry came in.
function buildFinish(entries, schema, opts) {
  const o = opts || {};
  const visible = (Array.isArray(entries) ? entries : []).filter((e) => !o.isVisible || o.isVisible(e));
  const ctx = buildContext(visible, o.relKeys);
  const rows = [];
  visible.forEach((e, at) => {
    const r = completeness(e, schema, ctx, o.checklist);
    if (r) rows.push({ ...r, path: e.path, name: e.name, category: String(e.category || ""), at });
  });
  const kinds = KINDS.map((k) => {
    const mine = rows.filter((r) => r.kind === k.id);
    return { id: k.id, label: k.label, one: k.one, entries: mine.length, complete: mine.filter((r) => r.complete).length, pct: average(mine) };
  }).filter((k) => k.entries || k.id !== "other");
  return {
    entries: rows,
    world: { entries: rows.length, complete: rows.filter((r) => r.complete).length, pct: average(rows) },
    kinds,
  };
}

// The rows of one kind ("all" for every kind), in the chosen order:
//   missing: the least finished first, then the most things missing, then by name
//   az: by name
//   written: kind by kind, in the order the entries came
function orderEntries(rows, order, kind) {
  const list = (rows || []).filter((r) => !kind || kind === "all" || r.kind === kind);
  const k = (r) => KIND_BY_ID[r.kind].order;
  if (order === "az") return list.sort(byName);
  if (order === "written") return list.sort((a, b) => k(a) - k(b) || a.at - b.at);
  return list.sort((a, b) => a.pct - b.pct || b.missing.length - a.missing.length || byName(a, b));
}

// Names that notes use as links but that have no page. `wantedFromEntries` is the one of Write the missing names;
// entries isVisible refuses are not read at all, so a name that only a hidden entry uses is never listed.
function wantedNames(entries, resolve, wantedFromEntries, isVisible, limit) {
  const visible = (Array.isArray(entries) ? entries : []).filter((e) => !isVisible || isVisible(e));
  return wantedFromEntries(visible, resolve).slice(0, limit || 6).map((w) => ({ name: w.name, count: w.count, guess: w.guess, guessed: w.guessed }));
}

module.exports = {
  CHECKLIST,
  KINDS,
  buildContext,
  buildFinish,
  completeness,
  kindOf,
  orderEntries,
  wantedNames,
};
