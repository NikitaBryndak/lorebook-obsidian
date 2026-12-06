"use strict";

const { azurLoreDate, loreRangeEnd, loreRangeStart } = require("./calendar");
const { factionRosters } = require("./diplomacy-roster");
const { applyFrontmatter, readFrontmatter } = require("./frontmatter");
const { VIEW_TYPE: LOCAL_GRAPH } = require("./local-graph");
const { azurAudienceList, azurFmVisible, azurMayChange, azurPathVisible, azurPrivNorm } = require("./privacy-model");
const { rebuildRecord, diplomacyRecordOptions } = require("./record");
const { emptyPeriod, loadRelationships, relationshipChanges } = require("./relationship-editor");
const { CHARACTER_RELATIONSHIPS, characterCategory, relationshipId } = require("./relationship-history");
const { azurIsEntryFm, azurScope } = require("./world-scope");
const { azurFoldViewHeader } = require("./view-controls");
const { buildWorldGraph, filterGraph, flat, presence, targetOf, tieSentence } = require("./world-graph-model");

// ---------- Relationship matrix: characters by characters, each cell tinted by the kind of tie ----------
// Rows and columns are the same people, ordered by house and then faction. A cell is tinted when the two are tied;
// a pair with no tie, or one that lacks a kind, offers to add it. Reading never writes. A tie is added through the
// relationship editor's own helpers (relationshipChanges and applyFrontmatter, then the Record is rebuilt), and only
// between two visible, editable notes that share an audience.
const VIEW_TYPE = "azur-relationship-matrix";
const LIMIT = 30;          // people shown when no house or faction is chosen: the most tied
const TOP_DEFAULT = LIMIT;
const MAX_PEOPLE = 100;    // the most people one grid ever holds (100 x 100 cells)
const KINDS = {
  heart: { name: "Heart", glyph: "H", keys: ["spouses", "partners", "lovers", "romantic"], add: "partners" },
  kin: { name: "Kin", glyph: "K", keys: ["parents", "children", "siblings", "family"], add: "family" },
  teach: { name: "Teachers", glyph: "T", keys: ["mentors", "subordinates"], add: "mentors" },
  friend: { name: "Friends", glyph: "F", keys: ["friends"], add: "friends" },
  rival: { name: "Rivals", glyph: "R", keys: ["rivals"], add: "rivals" },
  enemy: { name: "Enemies", glyph: "E", keys: ["enemies", "deep_hatred"], add: "enemies" },
  member: { name: "Membership", glyph: "M", keys: [] },
  other: { name: "Other", glyph: "O", keys: [] },
};
const ADD_KEYS = new Set(Object.values(KINDS).map((kind) => kind.add).filter(Boolean));
const KEY_TONE = new Map(Object.entries(KINDS).flatMap(([tone, { keys }]) => keys.map((key) => [key, tone])));
const TONE_ORDER = Object.keys(KINDS);
// The same kinds as a list, for the pure helpers: the seven kinds a cell can be tinted by, in the order a cell
// chooses its colour when a pair is tied in several ways. `add` says where a new tie of that kind is written: the
// property, and whether the other note gets the link too (a teacher is written only on the student's note).
const KIND_LIST = ["heart", "kin", "teach", "friend", "rival", "enemy", "member"].map((id) => ({
  id, label: KINDS[id].name, glyph: KINDS[id].glyph,
  add: KINDS[id].add ? { key: KINDS[id].add, mirror: KINDS[id].add !== "mentors" } : null,
}));
const KIND_BY_ID = Object.fromEntries(KIND_LIST.map((kind) => [kind.id, kind]));
// Which kind each relation property belongs to. Properties that fall under Other (respect, afraid_of, complicated,
// creators, counterparts) are drawn by the view but are not one of the seven kinds. children and subordinates arrive
// already turned round as parents and mentors.
const KEY_KIND = { ...Object.fromEntries([...KEY_TONE].filter(([, tone]) => tone !== "other")), allies: "friend" };
// What the pair is called, read from the tie's `from` to its `to`, and the other way round.
const WORDS = {
  partners: ["partners", "partners"], spouses: ["married", "married"], lovers: ["lovers", "lovers"],
  romantic: ["romantic interest in", "romantic interest from"],
  family: ["kin", "kin"], parents: ["child of", "parent of"], siblings: ["siblings", "siblings"],
  mentors: ["taught by", "taught"],
  friends: ["friends", "friends"], allies: ["allies", "allies"], rivals: ["rivals", "rivals"], enemies: ["enemies", "enemies"],
  deep_hatred: ["hates", "hated by"],
};
const pairId = (a, b) => JSON.stringify([a, b].sort());
const byName = (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
const groupType = (node) => /^house$/i.test(node.category) ? 0 : 1;
const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);

const spanStart = (span) => span.startOrdinal ?? span.s * 10000;
const spanEnd = (span) => span.endOrdinal ?? (span.e ?? Infinity) * 10000 + 9999;

function commonMembership(a, b, year) {
  const from = loreRangeStart(year), to = loreRangeEnd(year);
  let since = Infinity;
  for (const x of a) for (const y of b) {
    const start = Math.max(spanStart(x), spanStart(y));
    if (Math.max(start, from) <= Math.min(spanEnd(x), spanEnd(y), to)) since = Math.min(since, start);
  }
  return since;
}

// Count only visible pairs in the grid. Limit the pair scan before intersecting rosters. The model is dated: with a
// year, only the ties and memberships that hold then are drawn.
function buildRelationshipMatrix(graph, { group = "", year = null, limit = LIMIT } = {}) {
  const candidates = Array.from(graph.nodes.values()).filter((node) =>
    node.actor === "character" && !node.unresolved && presence(node, year, year) !== "before");
  const characters = new Map(candidates.map((node) => [node.id, node]));
  const links = new Map();
  const degree = new Map(candidates.map((node) => [node.id, 0]));
  for (const edge of filterGraph(graph, { year }).edges) {
    if (!characters.has(edge.a) || !characters.has(edge.b)) continue;
    const seen = new Set();
    const ties = edge.ties.filter((tie) => {
      if (!Object.hasOwn(CHARACTER_RELATIONSHIPS, tie.key)) return false;
      const id = relationshipId(tie);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (!ties.length) continue;
    links.set(pairId(edge.a, edge.b), ties);
    for (const path of [edge.a, edge.b]) degree.set(path, degree.get(path) + 1);
  }
  const byCharacter = new Map(candidates.map((node) => [node.id, new Map()]));
  const groups = [];
  const from = loreRangeStart(year), to = loreRangeEnd(year);
  for (const [id, roster] of factionRosters(graph)) {
    const node = graph.nodes.get(id);
    if (presence(node, year, year) === "before") continue;
    const members = new Map();
    for (const entry of roster.members) {
      if (!characters.has(entry.node.id)) continue;
      const spans = entry.spans.filter((span) => spanStart(span) <= to && spanEnd(span) >= from);
      if (spans.length) {
        members.set(entry.node.id, spans);
        byCharacter.get(entry.node.id).set(id, spans);
      }
    }
    if (members.size) groups.push({ ...node, members });
  }
  groups.sort((a, b) => groupType(a) - groupType(b) || byName(a, b));
  const chosen = groups.find((entry) => entry.id === group);
  const ordering = new Map(groups.map((entry, index) => [entry.id, index]));
  const firstGroup = (id) => Math.min(Infinity, ...Array.from(byCharacter.get(id).keys(), (path) => ordering.get(path)));
  const eligible = chosen ? candidates.filter(({ id }) => chosen.members.has(id)) : candidates;
  const rows = eligible.slice().sort((a, b) => degree.get(b.id) - degree.get(a.id) || byName(a, b)).slice(0, limit)
    .sort((a, b) => firstGroup(a.id) - firstGroup(b.id) || byName(a, b));
  const pairs = new Map(), counts = new Map(rows.map((node) => [node.id, 0]));
  for (const [index, a] of rows.entries()) for (const b of rows.slice(index + 1)) {
    const id = pairId(a.id, b.id);
    const ties = (links.get(id) || []).map((tie) => ({ ...tie, tone: KEY_TONE.get(tie.key) || "other" }));
    const memberships = byCharacter.get(a.id), other = byCharacter.get(b.id);
    for (const [path, spans] of memberships) {
      if (!other.has(path)) continue;
      const since = commonMembership(spans, other.get(path), year);
      if (since < Infinity) ties.push({ tone: "member", organization: graph.nodes.get(path), since: Number.isFinite(since) ? Math.floor(since / 10000) : null });
    }
    if (!ties.length) continue;
    ties.sort((a, b) => TONE_ORDER.indexOf(a.tone) - TONE_ORDER.indexOf(b.tone));
    pairs.set(id, ties);
    for (const path of [a.id, b.id]) counts.set(path, counts.get(path) + 1);
  }
  const top = rows.filter((node) => counts.get(node.id)).slice()
    .sort((a, b) => counts.get(b.id) - counts.get(a.id) || byName(a, b)).slice(0, 5);
  return { rows, pairs, groups, counts, top, eligibleCount: eligible.length, possible: rows.length * (rows.length - 1) / 2, chosen: chosen ? chosen.id : "" };
}

// ---------- pure helpers: ties read straight from a graph, the grid model without a date, and note text ----------

const pairKey = (a, b) => (a < b ? a + "\u0000" + b : b + "\u0000" + a);
const isCharacter = (node) => !node.unresolved && characterCategory(node.category);
const isOrganization = (node) => !node.unresolved && node.actor === "organization";
const isHouse = (node) => /^house$/i.test(String(node.category ?? "").trim());

// The year a tie began, when the notes say: the first of its dated periods, or the start of a marriage written the old way.
function tieYear(tie) {
  const years = [];
  for (const period of tie.periods || []) {
    const y = azurLoreDate(period.from)?.year;
    if (Number.isFinite(y)) years.push(y);
  }
  if (!years.length) for (const span of tie.legacySpans || []) if (Number.isFinite(span.s)) years.push(span.s);
  return years.length ? Math.min(...years) : null;
}

// What the tie is called for the person in `rowId`: "child of", "taught", or the name of the shared group.
function tieWord(tie, rowId) {
  if (tie.word) return tie.word;
  const w = WORDS[tie.key] || [String(tie.key).replace(/_/g, " "), String(tie.key).replace(/_/g, " ")];
  return tie.from === rowId ? w[0] : w[1];
}

// Every tie between two characters of `ids` that the matrix draws: Map of pairKey to [{ kind, key, from, to, year }].
function directTies(graph, ids) {
  const set = ids instanceof Set ? ids : new Set(ids), out = new Map();
  for (const edge of graph.edges) {
    if (!set.has(edge.a) || !set.has(edge.b)) continue;
    for (const tie of edge.ties || []) {
      const kind = KEY_KIND[tie.key];
      if (!kind) continue;
      const k = pairKey(edge.a, edge.b);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push({ kind, key: tie.key, from: tie.from, to: tie.to, year: tieYear(tie) });
    }
  }
  return out;
}

// The houses and factions of the world with the characters that belong to each: Map of id to
// { id, name, house, temporary, people: Set }. Membership is any members or contains tie, whichever note lists it.
function groupsOf(graph) {
  const groups = new Map();
  for (const edge of graph.edges) {
    const a = graph.nodes.get(edge.a), b = graph.nodes.get(edge.b);
    if (!a || !b) continue;
    const [person, org] = isCharacter(a) && isOrganization(b) ? [a, b] : isCharacter(b) && isOrganization(a) ? [b, a] : [];
    if (!person || !(edge.ties || []).some((t) => t.key === "members" || t.key === "contains")) continue;
    if (!groups.has(org.id)) groups.set(org.id, { id: org.id, name: org.name, house: isHouse(org), temporary: !!org.temporary, people: new Set() });
    groups.get(org.id).people.add(person.id);
  }
  return groups;
}

// Two characters of one house or faction are tied as members of it: Map of pairKey to member ties named for the group.
function membershipTies(groups, ids) {
  const set = ids instanceof Set ? ids : new Set(ids), out = new Map();
  for (const group of groups.values()) {
    const here = [...group.people].filter((id) => set.has(id)).sort();
    for (let i = 0; i < here.length; i++) for (let j = i + 1; j < here.length; j++) {
      const k = pairKey(here[i], here[j]);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push({ kind: "member", key: "members", word: group.name, group: group.id, year: null });
    }
  }
  return out;
}

// people: [{ id, name, house, faction }] in the order of the grid: by house, then faction, then name; those with no house
// or faction come after those who have one.
function orderPeople(people) {
  const text = (a, b) => (a === b ? 0 : !a ? 1 : !b ? -1 : a.localeCompare(b));
  return people.slice().sort((x, y) => text(x.house, y.house) || text(x.faction, y.faction) || byName(x, y));
}

// How many other characters each of `ids` is tied to, by the ties in `pairs`.
function degreeMap(pairs, ids) {
  const count = new Map(ids.map((id) => [id, 0]));
  for (const k of pairs.keys()) {
    const [a, b] = k.split("\u0000");
    if (count.has(a)) count.set(a, count.get(a) + 1);
    if (count.has(b)) count.set(b, count.get(b) + 1);
  }
  return count;
}

// The undated model of the grid. scope: "top" (the most tied), "all", or the id of a house or faction.
function buildMatrix(graph, { scope = "top", top = TOP_DEFAULT, max = MAX_PEOPLE } = {}) {
  const chars = [...graph.nodes.values()].filter(isCharacter);
  const charIds = new Set(chars.map((n) => n.id));
  const direct = directTies(graph, charIds);
  const degree = degreeMap(direct, [...charIds]);
  const ranked = chars.slice().sort((a, b) => degree.get(b.id) - degree.get(a.id) || byName(a, b));
  const groups = groupsOf(graph);
  const group = scope !== "top" && scope !== "all" ? groups.get(scope) : null;
  const chosen = group ? "group" : scope === "all" ? "all" : "top";
  const pool = group ? ranked.filter((n) => group.people.has(n.id)) : ranked;
  const limit = chosen === "top" ? top : max;
  const picked = pool.slice(0, limit);
  const homes = new Map();
  for (const g of groups.values()) for (const id of g.people) {
    if (!homes.has(id)) homes.set(id, { houses: [], factions: [] });
    if (g.house) homes.get(id).houses.push(g.name); else if (!g.temporary) homes.get(id).factions.push(g.name);
  }
  const first = (list) => (list && list.length ? list.slice().sort((a, b) => a.localeCompare(b))[0] : "");
  const people = orderPeople(picked.map((n) => ({ id: n.id, name: n.name, house: first(homes.get(n.id)?.houses), faction: first(homes.get(n.id)?.factions) })));
  const ids = new Set(people.map((p) => p.id));
  const pairs = new Map();
  for (const [k, ties] of directTies(graph, ids)) pairs.set(k, ties.slice());
  for (const [k, ties] of membershipTies(groups, ids)) pairs.set(k, (pairs.get(k) || []).concat(ties));
  const options = [...groups.values()].filter((g) => g.people.size >= 2)
    .sort((a, b) => (a.house === b.house ? a.name.localeCompare(b.name) : a.house ? -1 : 1))
    .map((g) => ({ id: g.id, label: g.name + " (" + g.people.size + ")", house: g.house }));
  return { people, pairs, scope: chosen === "group" ? scope : chosen, total: chars.length, pool: pool.length, capped: pool.length > picked.length, groups: options, groupName: group ? group.name : "" };
}

// The kind a cell shows: the first of KIND_LIST the pair is tied by that is switched on, or the first it has, ghosted.
function cellState(ties, off) {
  if (!ties || !ties.length) return null;
  const has = (kind) => ties.some((t) => t.kind === kind);
  const on = KIND_LIST.find((k) => has(k.id) && !(off && off.has(k.id)));
  if (on) return { kind: on.id, ghost: false };
  return { kind: KIND_LIST.find((k) => has(k.id)).id, ghost: true };
}

// The ties of a pair in the order of KIND_LIST.
function sortedPairTies(ties) {
  return (ties || []).slice().sort((a, b) => KIND_LIST.findIndex((k) => k.id === a.kind) - KIND_LIST.findIndex((k) => k.id === b.kind));
}

// "Most tied": how many of the others each person in the grid is tied to.
function topTied(model, n = 5) {
  const ids = model.people.map((p) => p.id), count = degreeMap(model.pairs, ids);
  return model.people.map((p) => ({ id: p.id, name: p.name, count: count.get(p.id) || 0 }))
    .filter((p) => p.count > 0).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, n);
}

// "N of M pairs tied".
function pairCounts(model) {
  const n = model.people.length;
  return { tied: model.pairs.size, total: n * (n - 1) / 2 };
}

// Which notes get which link when a tie of `kind` is added between a and b (paths). dir "ab": a taught b.
function planTie(kind, a, b, dir = "ab") {
  const add = KIND_BY_ID[kind] && KIND_BY_ID[kind].add;
  if (!add || !a || !b || a === b) return [];
  if (add.mirror) return [{ source: a, target: b, key: add.key }, { source: b, target: a, key: add.key }];
  return dir === "ba" ? [{ source: a, target: b, key: add.key }] : [{ source: b, target: a, key: add.key }];
}

// ---------- note text in, note text out ----------

const linkTarget = (raw) => {
  const m = /\[\[([^\]|#]+)/.exec(String(raw));
  return (m ? m[1] : String(raw)).trim();
};
// A link to `targetPath` that resolves from the note at `sourcePath`: the plain name when that finds the note.
function linkTo(targetPath, sourcePath, resolve) {
  const bare = targetPath.replace(/\.md$/i, "");
  for (const candidate of ["[[" + bare.split("/").pop() + "]]", "[[" + bare + "]]"]) {
    if (resolve(linkTarget(candidate), sourcePath) === targetPath) return candidate;
  }
  return "[[" + bare + "]]";
}
// The links a property holds as strings; a link written without quotes arrives from YAML as a nested list.
const rawItems = (value) => (Array.isArray(value) ? value : value == null || value === "" ? [] : [value])
  .map((item) => (Array.isArray(item) ? "[[" + (flat(item)[0] || "") + "]]" : String(item)));

// The note with `link` added under `key`, as the relationship editor would write it. null when it already lists the target.
function addTieToText(text, { key, link, targetPath, sourcePath, resolve, now }) {
  const fm = readFrontmatter(text);
  if (!fm) throw new Error("This note has no properties to write to.");
  const items = rawItems(fm[key]);
  if (items.some((raw) => resolve(linkTarget(raw), sourcePath) === targetPath)) return null;
  const changes = relationshipChanges({ ...fm, [key]: items }, [], [{ key, link, periods: [emptyPeriod()] }], (l) => l, (_key, raw) => raw);
  const lines = [key + ":", ...changes[key].map((v) => "  - " + JSON.stringify(String(v)))];
  return applyFrontmatter(text, { [key]: lines, updated: ["updated: " + now] });
}
// The note without that exact link under `key`: the undo of the above. null when it is not there. A property left
// empty is written as `key: []`, or taken out of the note altogether with `dropEmpty`.
function removeTieFromText(text, { key, link, now, dropEmpty = false }) {
  const fm = readFrontmatter(text);
  const items = fm ? rawItems(fm[key]) : [];
  const at = items.indexOf(link);
  if (at < 0) return null;
  items.splice(at, 1);
  const lines = items.length ? [key + ":", ...items.map((v) => "  - " + JSON.stringify(v))] : dropEmpty ? null : [key + ": []"];
  return applyFrontmatter(text, { [key]: lines, updated: ["updated: " + now] });
}
// Local time in the form the entry editor writes to `updated`.
const stamp = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
};

function audienceKey(fm) {
  const audience = azurAudienceList(fm.visible_to);
  return audience === null ? "public" : JSON.stringify([azurPrivNorm(fm.author), [...new Set(audience)].sort()]);
}

// Use the same drafts and frontmatter changes as Edit relationships. Obsidian processes one
// file at a time, so guard both snapshots and roll back any partial write when still untouched.
async function writeMatrixRelationship(app, from, to, key, { remove = false, inScope = () => true } = {}) {
  if (!ADD_KEYS.has(key) || from === to || ![from, to].every((path) => inScope(path) && azurPathVisible(path))) {
    throw new Error("Choose two visible characters in the same world.");
  }
  const files = [from, to].map((path) => app.vault.getAbstractFileByPath(path));
  if (files.some((file) => file?.extension !== "md")) throw new Error("A character note is unavailable.");
  const states = await Promise.all(files.map(async (file) => {
    const before = await app.vault.read(file);
    return { file, before, fm: readFrontmatter(before) };
  }));
  if (states.some(({ fm }) => !azurIsEntryFm(fm) || !characterCategory(flat(fm.category)[0]) || !azurFmVisible(fm) || !azurMayChange(fm))) {
    throw new Error("Both character notes must be editable and visible.");
  }
  if (audienceKey(states[0].fm) !== audienceKey(states[1].fm)) {
    throw new Error("The character notes have different audiences. Use the relationship editor to review the link.");
  }
  // A mentor is recorded on the student's note. Reciprocal kinds use the same key on both notes.
  const changes = key === "mentors" ? states.slice(0, 1) : states;
  const resolve = (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path;
  const now = stamp();
  const changed = () => new Error("The relationship has changed. Review it in the relationship editor.");
  for (const [index, state] of changes.entries()) {
    const { file, fm } = state, other = files[1 - index];
    // the plain name when it finds the note, the folder too when it does not
    const wiki = linkTo(other.path, file.path, resolve);
    const identify = (link) => resolve(targetOf(link), file.path) || targetOf(link);
    if (identify(wiki) !== other.path) throw new Error(`Could not make an unambiguous link to ${other.basename}.`);
    const original = loadRelationships(fm, [key], identify).filter((card) => identify(card.link) === other.path);
    if (remove && (original.length !== 1 || original[0].dated.length || original[0].legacy.length !== 1 || identify(original[0].legacy[0]) !== other.path)) throw changed();
    if (!remove && original.length) throw new Error("This relationship already exists. Review it in the relationship editor.");
    const updated = remove
      ? removeTieFromText(state.before, { key, link: original[0].legacy[0], now, dropEmpty: true })
      : addTieToText(state.before, { key, link: wiki, targetPath: other.path, sourcePath: file.path, resolve, now });
    if (updated === null) throw remove ? changed() : new Error("This relationship already exists. Review it in the relationship editor.");
    state.after = rebuildRecord(updated, file.basename, diplomacyRecordOptions(app, file.path));
  }
  const completed = [];
  try {
    for (const state of changes) {
      const { file, before, after } = state;
      await app.vault.process(file, (current) => {
        if (current !== before || !inScope(file.path) || !azurPathVisible(file.path)) {
          throw new Error(`The note changed while saving: ${file.basename}.`);
        }
        return after;
      });
      completed.push(state);
    }
  } catch (error) {
    const failures = [];
    for (const { file, before, after } of completed.reverse()) {
      try {
        await app.vault.process(file, (text) => {
          if (text !== after && text !== before) throw new Error("Concurrent edit");
          return before;
        });
      } catch (_) { failures.push(file.basename); }
    }
    if (failures.length) throw new Error(`${error.message} Review ${failures.join(", ")} for a partial update.`);
    throw error;
  }
}

// ---------- the view ----------

function azurRelationshipMatrix(plugin) {
  const { ItemView, Notice } = require("obsidian");
  const { app } = plugin;
  class MatrixView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.show = "top";           // "top" (the most tied), "all", or the id of a house or faction
      this.scopePath = "";
      this.off = new Set();
      this.added = new Map();      // pair id -> [[from, to, key]] written from this view, so they can be taken back
      this.cells = [];
      this.chips = new Map();
      this.kind = "friend";        // the kind of tie the picker will add
      this.dir = "ab";             // for a teacher: "ab" is the first of the pair teaching the second
      this.moreOpen = false;
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Relationship matrix"; }
    getIcon() { return "layout-grid"; }
    get group() { return this.show === "top" || this.show === "all" ? "" : this.show; }
    getState() { return { ...super.getState?.(), group: this.group, scope: this.show, off: [...this.off], path: this.scopePath }; }
    async setState(state, result) {
      this.scopePath = typeof state?.path === "string" ? state.path : "";
      this.show = typeof state?.scope === "string" && state.scope ? state.scope : typeof state?.group === "string" && state.group ? state.group : "top";
      this.off = new Set(Array.isArray(state?.off) ? state.off.filter((tone) => Object.hasOwn(KINDS, tone)) : []);
      if (super.setState) await super.setState(state, result);
      this.syncChips();
      this.refresh();
    }
    get inWorld() { return azurScope(plugin.settings, this.scopePath); }
    save() { try { app.workspace.requestSaveLayout?.(); } catch (_) { /* the choice is kept for this session */ } }
    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-matrix");
      const bar = root.createEl("header", { cls: "azur-view-bar azur-matrix-bar" });
      bar.createEl("h2", { cls: "azur-view-title", text: "Relationship matrix" });
      const legend = bar.createDiv({ cls: "azur-matrix-kinds", attr: { role: "group", "aria-label": "Relationship types" } });
      this.chips = new Map();
      for (const [tone, kind] of Object.entries(KINDS)) {
        const chip = legend.createEl("button", { cls: "azur-matrix-chip", attr: { type: "button", "data-tone": tone, "aria-pressed": String(!this.off.has(tone)) } });
        chip.createSpan({ cls: "azur-matrix-swatch", attr: { "aria-hidden": "true" } });
        chip.createSpan({ text: kind.name });
        chip.addEventListener("click", () => {
          if (this.off.has(tone)) this.off.delete(tone); else this.off.add(tone);
          this.syncChips();
          this.updateSelection();
          this.renderPair();
          this.save();
        });
        this.chips.set(tone, chip);
      }
      bar.createSpan({ cls: "azur-matrix-order", text: "Order: house, then faction" });
      this.groupSelect = bar.createEl("select", { attr: { "aria-label": "Whose ties to show" } });
      this.groupSelect.addEventListener("change", () => {
        this.show = this.groupSelect.value;
        this.selected = null;
        this.refresh();
        this.save();
      });
      const body = root.createDiv({ cls: "azur-matrix-body" });
      this.grid = body.createDiv({ cls: "azur-matrix-grid", attr: { tabindex: "0", "aria-label": "Scroll relationship matrix" } });
      this.panel = body.createEl("aside", { cls: "azur-matrix-panel", attr: { "aria-label": "Selected pair" } });
      azurFoldViewHeader(this, plugin, root, bar, { panels: [this.panel] });
      const queue = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.refresh(), 200); };
      this.registerEvent(app.metadataCache.on("changed", queue));
      this.registerEvent(app.vault.on("delete", queue));
      this.registerEvent(app.vault.on("rename", (file, oldPath) => { if (oldPath === this.scopePath) this.scopePath = file.path; queue(); }));
      this.refresh();
    }
    async onClose() { clearTimeout(this.timer); this.grid = null; }
    onLorebookYearChange() { this.refresh(); }
    syncChips() {
      for (const [tone, chip] of this.chips) chip.setAttribute("aria-pressed", String(!this.off.has(tone)));
    }
    refresh() {
      if (!this.grid) return;
      const inScope = this.inWorld;
      const records = app.vault.getMarkdownFiles().filter((file) => inScope(file.path)).flatMap((file) => {
        const fm = app.metadataCache.getFileCache(file)?.frontmatter;
        return azurIsEntryFm(fm) && azurFmVisible(fm) ? [{ path: file.path, name: file.basename, fm, category: flat(fm.category)[0] || "" }] : [];
      });
      this.graph = buildWorldGraph(records, (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path);
      const build = () => buildRelationshipMatrix(this.graph, { group: this.group, year: plugin.worldYear, limit: this.show === "top" ? TOP_DEFAULT : MAX_PEOPLE });
      this.model = build();
      if (this.group && this.model.chosen !== this.group) {      // the house or faction is gone, or has nobody on this date
        this.show = "top";
        this.model = build();
      }
      const { groups, rows } = this.model;
      this.fillScope(groups);
      if (!this.selected?.every((path) => rows.some(({ id }) => id === path))) this.selected = this.defaultPair();
      this.renderGrid();
      this.updateSelection();
      this.renderPair();
    }
    fillScope(groups) {
      const select = this.groupSelect;
      select.replaceChildren();
      select.createEl("option", { text: `The ${TOP_DEFAULT} most tied`, value: "top" });
      select.createEl("option", { text: `Everyone, the ${MAX_PEOPLE} most tied`, value: "all" });
      for (const [label, kind] of [["Houses", 0], ["Factions", 1]]) {
        const list = groups.filter((group) => groupType(group) === kind);
        if (!list.length) continue;
        const section = select.createEl("optgroup", { attr: { label } });
        for (const group of list) section.createEl("option", { text: `${group.name} (${group.members.size})`, value: group.id });
      }
      select.value = this.show;
    }
    // The pair to open on: the most tied person and the first they are tied to.
    defaultPair() {
      const { rows, pairs, top } = this.model;
      const first = top[0] || rows[0];
      if (!first || rows.length < 2) return null;
      const other = rows.find(({ id }) => id !== first.id && pairs.has(pairId(first.id, id))) || rows.find(({ id }) => id !== first.id);
      return [first.id, other.id];
    }
    portrait(parent, node) {
      const image = flat(node.fm.cover_image)[0];
      const cover = image && app.metadataCache.getFirstLinkpathDest(targetOf(image), node.id);
      const initial = () => parent.createSpan({ cls: "azur-matrix-portrait azur-matrix-initial", text: Array.from(node.name)[0], attr: { "aria-hidden": "true" } });
      if (cover) {
        const img = parent.createEl("img", { cls: "azur-matrix-portrait", attr: { src: app.vault.getResourcePath(cover), alt: "", loading: "lazy" } });
        try {
          const focus = plugin.azurFocus?.get?.(node.fm, node.id);
          if (focus) img.style.objectPosition = focus.x + "% " + focus.y + "%";
        } catch (_) { /* the default crop */ }
        img.addEventListener("error", () => img.replaceWith(initial()), { once: true });
      } else initial();
    }
    renderGrid() {
      this.grid.replaceChildren();
      const { rows, pairs, possible, eligibleCount } = this.model;
      const status = this.grid.createDiv({ cls: "azur-matrix-status" });
      status.setText(`${pairs.size} of ${possible} pairs tied · ${rows.length}${eligibleCount > rows.length ? ` of ${eligibleCount}` : ""} characters`);
      if (eligibleCount > rows.length) {
        const chosen = this.model.groups.find(({ id }) => id === this.group);
        this.grid.createDiv({ cls: "azur-matrix-note", text: `Showing the ${rows.length} most tied of ${eligibleCount}${chosen ? ` people in ${chosen.name}` : " characters"}. Pick a house or faction to see its people.` });
      }
      this.cells = [];
      this.headers = [];
      if (!rows.length) {
        this.grid.createEl("p", { text: "No characters in scope." });
        return;
      }
      const table = this.grid.createEl("table", { cls: "azur-matrix-table", attr: { "aria-label": "Character relationship pairs, ordered by house and faction" } });
      const head = table.createEl("thead").createEl("tr");
      head.createEl("th", { cls: "azur-matrix-corner", text: "House, then faction", attr: { scope: "col" } });
      const header = (row, node, scope) => {
        const th = row.createEl("th", { cls: "azur-matrix-" + scope, attr: { scope } });
        const label = th.createDiv({ cls: "azur-matrix-header" });
        this.portrait(label, node);
        label.createSpan({ text: node.name });
        this.headers.push({ el: th, path: node.id });
        // a name picks the person for that side of the pair, keeping the other side where it is
        th.addEventListener("click", () => this.pickPerson(node.id, scope === "row" ? 0 : 1));
      };
      rows.forEach((node) => header(head, node, "col"));
      const body = table.createEl("tbody");
      for (const [r, a] of rows.entries()) {
        const row = body.createEl("tr");
        header(row, a, "row");
        for (const [c, b] of rows.entries()) {
          const cell = row.createEl("td");
          if (r === c) {
            cell.addClass("azur-matrix-diagonal");
            cell.setAttribute("aria-label", "Same character");
            this.cells.push(null);
            continue;
          }
          const id = pairId(a.id, b.id);
          const ties = pairs.get(id) || [];
          const button = cell.createEl("button", { cls: "azur-matrix-cell", attr: { type: "button", tabindex: "-1", "aria-pressed": "false" } });
          const label = `${a.name} and ${b.name}: ${ties.length ? [...new Set(ties.map(({ tone }) => KINDS[tone].name))].join(", ") : "No tie recorded"}`;
          button.setAttribute("aria-label", label);
          button.title = label;
          const index = this.cells.length;
          this.cells.push({ button, id, from: a.id, to: b.id, ties });
          button.addEventListener("click", () => {
            this.selected = [a.id, b.id];
            this.focusIndex = index;
            this.updateSelection();
            this.renderPair();
          });
          button.addEventListener("keydown", (event) => this.moveCell(event, r, c));
        }
      }
      this.focusIndex = this.cells.findIndex((cell) => this.selected && cell?.from === this.selected[0] && cell.to === this.selected[1]);
      if (this.focusIndex < 0) this.focusIndex = this.cells.findIndex(Boolean);
    }
    // Choose a person for one end of the pair (0 the row, 1 the column), keeping the other end unless it is the same person.
    pickPerson(path, at) {
      const rows = this.model.rows;
      let other = this.selected ? this.selected[1 - at] : null;
      if (!other || other === path) other = (rows.find(({ id }) => id !== path && this.model.pairs.has(pairId(path, id))) || rows.find(({ id }) => id !== path))?.id;
      if (!other) return;
      this.selected = at === 0 ? [path, other] : [other, path];
      const index = this.cells.findIndex((cell) => cell?.from === this.selected[0] && cell.to === this.selected[1]);
      if (index >= 0) this.focusIndex = index;
      this.updateSelection();
      this.renderPair();
    }
    moveCell(event, row, col) {
      const size = this.model.rows.length;
      const steps = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (!Object.hasOwn(steps, event.key)) return;
      event.preventDefault();
      const [y, x] = steps[event.key];
      do { row += y; col += x; } while (row === col && row >= 0 && row < size);
      if (row < 0 || col < 0 || row >= size || col >= size) return;
      this.focusIndex = row * size + col;
      this.updateSelection();
      this.cells[this.focusIndex]?.button.focus();
    }
    updateSelection() {
      const selected = this.selected ? pairId(...this.selected) : "";
      for (const { el, path } of this.headers || []) el.classList.toggle("is-selected", !!this.selected?.includes(path));
      for (const [i, cell] of this.cells.entries()) if (cell) {
        const { button, id, ties } = cell;
        const tie = ties.find(({ tone }) => !this.off.has(tone)) || ties[0];
        button.tabIndex = i === this.focusIndex ? 0 : -1;
        const glyph = tie ? KINDS[tie.tone].glyph : "";
        if (button.textContent !== glyph) button.textContent = glyph;
        if (tie) button.dataset.tone = tie.tone;
        else delete button.dataset.tone;
        button.classList.toggle("is-ghost", !!tie && this.off.has(tie.tone));
        button.setAttribute("aria-pressed", String(id === selected));
      }
    }
    openFile(path) {
      const file = app.vault.getAbstractFileByPath(path);
      if (file?.extension === "md" && this.inWorld(path)) app.workspace.getLeaf("tab").openFile(file).catch((error) => new Notice(error.message));
    }
    openGraph(path) {
      if (!this.canOpenGraph || !this.inWorld(path)) return;
      app.workspace.getLeaf("tab").setViewState({ type: LOCAL_GRAPH, active: true, state: { focus: path } })
        .catch((error) => new Notice(error.message));
    }
    button(parent, text, action, cls) {
      const button = parent.createEl("button", { text, cls, attr: { type: "button" } });
      button.addEventListener("click", action);
      return button;
    }
    get canOpenGraph() { return plugin.settings?.worldGraph !== false; }
    renderPair() {
      const panel = this.panel;
      panel.replaceChildren();
      if (!this.selected) {
        panel.createEl("p", { text: "Select a pair to view its relationships." });
      } else {
        const [a, b] = this.selected.map((id) => this.graph.nodes.get(id));
        const id = pairId(a.id, b.id);
        const ties = this.model.pairs.get(id) || [];
        const title = panel.createEl("h3", { cls: "azur-matrix-pair" });
        this.portrait(title, a);
        title.createSpan({ text: a.name + " · " + b.name });
        this.portrait(title, b);
        const actions = panel.createDiv({ cls: "azur-matrix-actions" });
        for (const node of [a, b]) this.button(actions, "Open " + node.name, () => this.openFile(node.id));
        if (this.canOpenGraph) this.button(actions, "Show local graph", () => this.openGraph(a.id));
        if (ties.length) {
          const lead = ties.find(({ tone }) => !this.off.has(tone)) || ties[0];
          panel.createDiv({ cls: "azur-matrix-word", text: cap(tieWord({ ...lead, word: lead.organization?.name }, a.id)), attr: { "data-tone": lead.tone } });
          for (const tie of ties) {
            const box = panel.createDiv({ cls: "azur-matrix-tie" + (this.off.has(tie.tone) ? " is-off" : ""), attr: { "data-tone": tie.tone } });
            box.createEl("strong", { text: KINDS[tie.tone].name });
            box.createDiv({ text: tie.organization ? "Shared membership in " + tie.organization.name + (tie.since === null ? "" : " since " + tie.since) :
              tieSentence(tie, (path) => this.graph.nodes.get(path).name) });
          }
          if ((this.added.get(id) || []).length) this.button(panel, "Remove the tie added here", () => this.undo(a.id, b.id), "azur-matrix-undo").disabled = this.saving;
          const more = panel.createEl("details", { cls: "azur-matrix-more" });
          more.open = this.moreOpen;
          more.addEventListener("toggle", () => { this.moreOpen = more.open; });
          more.createEl("summary", { text: "Add another kind of tie" });
          this.picker(more, a, b, ties);
        } else {
          const empty = panel.createDiv({ cls: "azur-matrix-tie azur-matrix-empty" });
          empty.createEl("p", { text: "No tie recorded for this pair." });
          this.picker(empty, a, b, ties);
        }
      }
      if (this.model.top.length) {
        panel.createEl("h4", { text: "Most tied in this matrix" });
        const list = panel.createEl("ol", { cls: "azur-matrix-top" });
        const maximum = this.model.counts.get(this.model.top[0].id);
        for (const node of this.model.top) {
          const row = list.createEl("li").createEl("button", { cls: "azur-matrix-topbtn", attr: { type: "button" } });
          const count = this.model.counts.get(node.id);
          row.setAttribute("aria-label", `${node.name}: ${count} ${count === 1 ? "tie" : "ties"}`);
          this.portrait(row, node);
          row.createSpan({ text: node.name });
          row.createSpan({ cls: "azur-matrix-count", attr: { "aria-hidden": "true" } }).style.setProperty("--azm-count", `${100 * count / maximum}%`);
          row.createEl("strong", { text: String(count) });
          row.addEventListener("click", () => this.pickPerson(node.id, 0));
        }
      }
    }
    // The kind of tie to add: chips for the kinds this pair lacks, who taught whom for a teacher, then the button.
    picker(parent, a, b, ties) {
      const have = new Set(ties.map(({ tone }) => tone));
      if (!KIND_BY_ID[this.kind]?.add || have.has(this.kind)) this.kind = (KIND_LIST.find((kind) => kind.add && !have.has(kind.id)) || KIND_BY_ID.friend).id;
      const box = parent.createDiv({ cls: "azur-matrix-picker" });
      if (!ties.length) box.createEl("p", { cls: "azur-matrix-hint", text: "Pick the kind of tie. It is written into the notes and the cell takes its colour." });
      const kinds = box.createDiv({ cls: "azur-matrix-kinds", attr: { role: "group", "aria-label": "Kind of tie" } });
      for (const kind of KIND_LIST) {
        const chip = kinds.createEl("button", { cls: "azur-matrix-chip", attr: { type: "button", "data-tone": kind.id, "aria-pressed": String(this.kind === kind.id) } });
        chip.createSpan({ cls: "azur-matrix-swatch", attr: { "aria-hidden": "true" } });
        chip.createSpan({ text: kind.label });
        if (!kind.add) { chip.disabled = true; chip.title = "Membership comes from the houses and factions each character belongs to. Use Edit relationships on a character."; }
        else if (have.has(kind.id)) { chip.disabled = true; chip.title = "These two already have this kind of tie."; }
        chip.addEventListener("click", () => { this.kind = kind.id; this.renderPair(); });
      }
      if (this.kind === "teach") {
        const who = box.createDiv({ cls: "azur-matrix-kinds", attr: { role: "group", "aria-label": "Who taught whom" } });
        for (const [value, text] of [["ab", `${a.name} taught ${b.name}`], ["ba", `${b.name} taught ${a.name}`]]) {
          const chip = who.createEl("button", { cls: "azur-matrix-chip", text, attr: { type: "button", "aria-pressed": String(this.dir === value) } });
          chip.addEventListener("click", () => { this.dir = value; this.renderPair(); });
        }
      }
      const add = this.button(box, this.saving ? "Adding…" : "Add the tie", () => this.addTie(a.id, b.id), "mod-cta");
      const editable = [a, b].every(({ fm }) => azurMayChange(fm));
      const sharedAudience = audienceKey(a.fm) === audienceKey(b.fm);
      add.disabled = this.saving || !editable || !sharedAudience || !KIND_BY_ID[this.kind].add || have.has(this.kind);
      if (!editable || !sharedAudience) box.createEl("p", {
        text: !editable ? "Both character notes must be editable to add a tie here." : "These notes have different audiences. Review the tie in the relationship editor.",
      });
    }
    // Wait, up to a moment, until Obsidian has read the notes that were just written, so the grid is drawn from them.
    settle(paths) {
      return new Promise((resolve) => {
        const left = new Set(paths);
        if (!left.size) return resolve();
        let ref, timer;
        const done = () => { clearTimeout(timer); if (ref) app.metadataCache.offref(ref); resolve(); };
        ref = app.metadataCache.on("changed", (file) => { left.delete(file.path); if (!left.size) done(); });
        timer = setTimeout(done, 2500);
      });
    }
    async addTie(aPath, bPath) {
      if (this.saving) return;
      const plan = planTie(this.kind, aPath, bPath, this.dir);
      if (!plan.length) return;
      // a reciprocal kind is written to both notes in one go; a teacher only to the student's
      const { source, target, key } = plan[0];
      await this.write(async () => {
        await writeMatrixRelationship(app, source, target, key, { inScope: this.inWorld });
        const id = pairId(aPath, bPath);
        this.added.set(id, (this.added.get(id) || []).concat([[source, target, key]]));
        new Notice("Relationship saved.");
        return plan.map((step) => step.source);
      });
    }
    // Take back every tie added here for this pair, the latest first.
    async undo(aPath, bPath) {
      const id = pairId(aPath, bPath), receipts = this.added.get(id) || [];
      if (this.saving || !receipts.length) return;
      const touched = [];
      await this.write(async () => {
        while (receipts.length) {
          const [from, to, key] = receipts[receipts.length - 1];
          await writeMatrixRelationship(app, from, to, key, { remove: true, inScope: this.inWorld });
          touched.push(from, ...(key === "mentors" ? [] : [to]));
          receipts.pop();
        }
        this.added.delete(id);
        new Notice("Relationship removed.");
        return touched;
      });
    }
    async write(action) {
      this.saving = true;
      this.renderPair();
      try {
        await this.settle(await action());
      } catch (error) { new Notice(error.message); }
      finally {
        this.saving = false;
        if (this.grid) this.refresh();
      }
    }
  }

  plugin.registerView(VIEW_TYPE, (leaf) => new MatrixView(leaf));
  plugin.addCommand({ id: "open-relationship-matrix", name: "Open relationship matrix", callback: async () => {
    const ws = app.workspace;
    try {
      const existing = ws.getLeavesOfType(VIEW_TYPE)[0];
      const leaf = existing || ws.getLeaf("tab");
      if (!existing) await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { path: ws.getActiveFile()?.path || "" } });
      await ws.revealLeaf(leaf);
    } catch (error) { new Notice(`Could not open the relationship matrix: ${error.message}`); }
  } });
}

// Both sets of helpers are public: the dated model and the writer of this build, and the pure helpers of the undated
// model and of note text. KINDS is the list of the seven kinds with where each is written; KIND_TONES is the same
// by tone, with Other.
azurRelationshipMatrix.helpers = {
  KINDS: KIND_LIST, KIND_TONES: KINDS, KEY_KIND, VIEW_TYPE, TOP_DEFAULT, MAX_PEOPLE,
  pairKey, tieYear, tieWord, directTies, groupsOf, membershipTies, orderPeople, buildMatrix, cellState, sortedPairTies, topTied, pairCounts,
  planTie, linkTo, addTieToText, removeTieFromText,
  buildRelationshipMatrix, writeMatrixRelationship,
};
module.exports = Object.assign({ azurRelationshipMatrix }, azurRelationshipMatrix.helpers);
