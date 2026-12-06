"use strict";

const { azurLoreDate, azurLoreDateText, loreDateValueText, loreRangeEnd, loreRangeStart } = require("./calendar");
const { parseDatedImages } = require("./dated-images");
const { azurPathVisible, azurFmVisible } = require("./privacy-model");
const { azurTieBond, azurTieDetails, azurTieFor } = require("./note-text");
const { factionRoles, periodLinkTarget } = require("./relationship-history");
const { azurIsEntryFm, azurIsHistoricalEvent, azurScope } = require("./world-scope");
const { azurLoreGraph } = require("./world-history");
const { azurFoldViewHeader } = require("./view-controls");
const { KIND_PRIORITY, buildWorldGraph, flat, roleWord, targetOf } = require("./world-graph-model");

// ---------- Life of a character ----------
// A character page read as a life. A year is chosen on a scrubber; the portrait dated for that year, the ties that
// exist that year, the role held and the factions belonged to all follow it, beside a vertical line of dated events.
// Every fact comes from what the notes already say: `start` and `end` (born, died), the relationship history
// (`relationship_periods`, marriage dates written after a spouse), `faction_roles`, the faction notes' `membership_log`
// and Faction membership entries, and `dated_images`. Nothing is invented: what the notes do not date stays out of the
// line, and a part with nothing to show says so. Display only: it never writes to a note.
const VIEW_TYPE = "azur-life";

// ---------- pure helpers (the tests use them) ----------

const yearStart = (y) => y * 10000;
const yearEnd = (y) => y * 10000 + 9999;
const yearOfOrdinal = (o) => Math.floor(o / 10000);
const finite = (n) => Number.isFinite(n);
// 6110000 -> "0611"; 6110304 -> "0611-03-04"; the end of a year-only date is the year again
function ordinalText(o) {
  const y = yearOfOrdinal(o), rest = o - y * 10000;
  return azurLoreDateText(rest === 0 || rest === 9999 ? { year: y } : { year: y, month: Math.floor(rest / 100), day: rest % 100 });
}
const nameOfPath = (p) => String(p || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "");

// The ordinal spans (start, end, either may be open) a tie carries. A tie with none is undated: it has always been.
function tieSpans(tie) {
  const out = [];
  for (const p of tie.periods || []) out.push({ s: loreRangeStart(p.from), e: loreRangeEnd(p.to) });
  for (const h of tie.historySpans || []) out.push({ s: h.startOrdinal ?? -Infinity, e: h.endOrdinal ?? Infinity });
  for (const l of tie.legacySpans || []) out.push({ s: l.startOrdinal ?? -Infinity, e: l.endOrdinal ?? Infinity });
  return mergeSpans(out);
}
// Spans that touch or overlap become one. Sorted by start.
function mergeSpans(spans) {
  const sorted = spans.filter((x) => x.s <= x.e).slice().sort((a, b) => a.s - b.s || a.e - b.e), out = [];
  for (const sp of sorted) {
    const last = out[out.length - 1];
    if (last && sp.s <= last.e + 1) last.e = Math.max(last.e, sp.e);
    else out.push({ s: sp.s, e: sp.e });
  }
  return out;
}
// Does a span touch any part of the year?
const spanInYear = (sp, year) => year === null ? sp.s === -Infinity && sp.e === Infinity : sp.s <= yearEnd(year) && sp.e >= yearStart(year);

// What each role (the other entry, as the character sees it) is called on the line and in the chip, and the colour
// it takes. `out` writes the event for the other's name; `adopted` and the like replace it for a parent or child.
const TIES = {
  friend: { kind: "Friend", chip: "friends", tone: "friend", out: (n) => "Befriends " + n },
  rival: { kind: "Rival", chip: "rival", tone: "rival", out: (n) => n + " becomes a rival" },
  enemy: { kind: "Enemy", chip: "enemy", tone: "enemy", out: (n) => n + " becomes an enemy" },
  hates: { kind: "Hatred", chip: "hates", tone: "enemy", out: (n) => "Comes to hate " + n },
  "hated by": { kind: "Hatred", chip: "hated by", tone: "enemy", out: (n) => "Hated by " + n },
  fears: { kind: "Fear", chip: "fears", tone: "rival", out: (n) => "Comes to fear " + n },
  "feared by": { kind: "Fear", chip: "feared by", tone: "rival", out: (n) => "Feared by " + n },
  "romantic interest in": { kind: "Romance", chip: "smitten", tone: "heart", out: (n) => "Falls for " + n },
  "romantic interest from": { kind: "Romance", chip: "admired", tone: "heart", out: (n) => "Admired romantically by " + n },
  lover: { kind: "Lovers", chip: "lovers", tone: "heart", out: (n) => "Becomes lovers with " + n },
  spouse: { kind: "Married", chip: "married", tone: "heart", out: (n) => "Marries " + n },
  partner: { kind: "Partners", chip: "partners", tone: "heart", out: (n) => "Partners with " + n },
  kin: { kind: "Kin", chip: "kin", tone: "kin", out: (n) => "Becomes kin of " + n },
  sibling: { kind: "Sibling", chip: "sibling", tone: "kin", out: (n) => "Becomes a sibling of " + n },
  parent: { kind: "Parent", chip: "parent", tone: "kin", out: (n) => "Becomes a child of " + n },
  child: { kind: "Child", chip: "child", tone: "kin", out: (n) => "Becomes a parent of " + n },
  mentor: { kind: "Taught", chip: "mentor", tone: "teach", out: (n) => "Is taught by " + n },
  mentee: { kind: "Teaches", chip: "pupil", tone: "teach", out: (n) => "Teaches " + n },
  respects: { kind: "Respect", chip: "respects", tone: "teach", out: (n) => "Comes to respect " + n },
  "respected by": { kind: "Respect", chip: "respected", tone: "teach", out: (n) => "Respected by " + n },
  subordinate: { kind: "Command", chip: "commands", tone: "teach", out: (n) => "Takes " + n + " as a subordinate" },
  superior: { kind: "Command", chip: "answers to", tone: "teach", out: (n) => "Comes under " + n },
  creator: { kind: "Creator", chip: "creator", tone: "teach", out: (n) => "Is created by " + n },
  creation: { kind: "Creation", chip: "creation", tone: "teach", out: (n) => "Creates " + n },
  counterpart: { kind: "Counterpart", chip: "counterpart", tone: "rival", out: (n) => "Counterpart of " + n },
  "complicated bond": { kind: "Bond", chip: "complicated", tone: "rival", out: (n) => "A complicated bond with " + n },
  ally: { kind: "Ally", chip: "ally", tone: "friend", out: (n) => "Becomes an ally of " + n },
};
const BONDS = {
  adopted: { child: ["Adopted", "adopted", (n) => "Adopts " + n], parent: ["Adopted", "adopted", (n) => "Is adopted by " + n] },
  step: { child: ["Step", "stepchild", (n) => "Gains a stepchild, " + n], parent: ["Step", "stepparent", (n) => "Gains a stepparent, " + n] },
  foster: { child: ["Foster", "foster child", (n) => "Fosters " + n], parent: ["Foster", "foster parent", (n) => "Is fostered by " + n] },
};
const tieWords = (role, bond) => {
  const base = TIES[role] || { kind: role ? role[0].toUpperCase() + role.slice(1) : "Tie", chip: role || "tie", tone: "kin", out: (n) => role + " " + n };
  const b = bond && BONDS[bond] && BONDS[bond][role];
  return b ? { kind: b[0], chip: b[1], tone: base.tone, out: b[2] } : base;
};

// The latest dated portrait whose date is not after the year (a portrait that has ended before it does not count).
// With nothing dated at all, the entry's cover stands in. `image` is "" when there is nothing to show for the year.
function portraitForYear(fm, year) {
  const images = parseDatedImages(fm && fm.dated_images);
  let best = null;
  for (const p of images) {
    if (!spanInYear({ s: loreRangeStart(p.from), e: loreRangeEnd(p.to) }, year)) continue;
    if (!best || loreRangeStart(p.from) > loreRangeStart(best.from)) best = p;
  }
  if (best) {
    const when = best.from !== null ? " dated " + loreDateValueText(best.from) : best.to !== null ? " until " + loreDateValueText(best.to) : "";
    return { image: best.image, dated: !!when, from: best.from, caption: "Portrait" + when + (best.description ? " · " + best.description : "") };
  }
  if (images.length) {
    const first = images.map((p) => loreRangeStart(p.from)).filter(finite).sort((a, b) => a - b)[0];
    const caption = year === null ? "No portrait for an undated year" : first !== undefined && yearStart(year) < first ? "Nothing dated before " + yearOfOrdinal(first) : "Nothing dated for " + year;
    return { image: "", dated: true, from: null, caption };
  }
  const cover = flat(fm && fm.cover_image)[0];
  return cover ? { image: cover, dated: false, from: null, caption: "Cover image, not dated" } : { image: "", dated: false, from: null, caption: "No dated portraits yet" };
}

// The character's whole life, read from the world graph: every dated event, every tie and faction with the spans it
// held, the roles, the portraits. `opts.resolve(target, sourcePath)` finds a note path from a link; without it, names match.
function lifeModel(graph, id, opts = {}) {
  const node = graph && graph.nodes.get(id);
  if (!node || node.unresolved || node.actor !== "character") return null;
  const fm = node.fm || {};
  const events = [];
  const add = (ord, kind, tone, text, extra = {}) => {
    if (!finite(ord)) return;
    events.push({ ord, year: yearOfOrdinal(ord), date: ordinalText(ord), kind, tone, text, image: "", ...extra });
  };
  const born = azurLoreDate(fm.start), died = azurLoreDate(fm.end);
  if (born) add(born.ordinal, "Born", "kin", "Born");
  if (died) add(died.ordinal, "Died", "muted", "Dies");
  for (const event of opts.events || []) {
    const date = azurLoreDate(event.fm.start);
    if (date) add(date.ordinal, "Event", "teach", event.name, { ref: event.path });
  }

  const ownDetails = azurTieDetails(fm);
  const people = new Map(), factions = new Map();
  for (const { to, edge } of graph.adj.get(id) || []) {
    const other = graph.nodes.get(to);
    if (!other || other.unresolved || to === id) continue;
    for (const tie of edge.ties || []) {
      const spans = tieSpans(tie), outgoing = tie.from === id;
      if (other.actor === "organization") {
        if (tie.key !== "members" && tie.key !== "contains") continue;
        if (!factions.has(to)) factions.set(to, { id: to, name: other.name, dated: [], undated: false });
        const f = factions.get(to);
        if (spans.length) f.dated.push(...spans); else f.undated = true;
      } else if (other.actor === "character") {
        if (!outgoing && ["romantic", "afraid_of", "deep_hatred", "respect"].includes(tie.key)) continue;
        const role = roleWord(tie.key, outgoing);
        let bond = null;
        if (role === "parent" || role === "child") {
          const said = azurTieFor(ownDetails, "[[" + other.name + "]]") || azurTieFor(azurTieDetails(other.fm), "[[" + node.name + "]]");
          bond = azurTieBond(tie.text) || azurTieBond(said);
        }
        if (!people.has(to)) people.set(to, { id: to, name: other.name, entries: [] });
        people.get(to).entries.push({ key: tie.key, kind: tie.kind, role, bond, spans, born: other.born });
      }
    }
  }

  // the faction lanes: dated spans win over a plain "member of" line
  const lanes = [];
  const roles = factionRoles(fm).flatMap((r) => {
    const target = periodLinkTarget(r.link), path = opts.resolve ? opts.resolve(target, id) : null;
    const hit = path && graph.nodes.get(path);
    if (path && !hit) return [];
    return [{ s: loreRangeStart(r.from), e: loreRangeEnd(r.to), title: String(r.title || "").trim(), name: hit ? hit.name : nameOfPath(target), id: hit ? hit.id : "" }];
  });
  for (const f of factions.values()) {
    const spans = mergeSpans(f.dated);
    if (!spans.length && !f.undated) continue;
    const own = roles.filter((r) => r.id === f.id || (!r.id && r.name.toLowerCase() === f.name.toLowerCase()));
    lanes.push({ id: f.id, name: f.name, spans: spans.length ? spans : [{ s: -Infinity, e: Infinity }], dated: spans.length > 0 });
    spans.forEach((sp) => {
      const title = finite(sp.s) ? own.find((r) => r.s <= sp.s && r.e >= sp.s)?.title : "";
      if (finite(sp.s)) add(sp.s, "Joined", "member", "Joins " + f.name + (title ? " as " + title : ""), { ref: f.id });
      if (finite(sp.e)) add(sp.e, "Left", "member", "Leaves " + f.name, { ref: f.id });
    });
  }

  // the ties: one record per person, with each way they were tied
  const ties = [];
  for (const p of people.values()) {
    const entries = p.entries;
    entries.forEach((en) => {
      const w = tieWords(en.role, en.bond);
      en.words = w;
      en.spans.forEach((sp) => { if (finite(sp.s)) add(sp.s, w.kind, w.tone, w.out(p.name), { ref: p.id }); });
    });
    const starts = entries.flatMap((en) => en.spans.map((sp) => sp.s)).filter(finite);
    ties.push({ ...p, order: starts.length ? Math.min(...starts) : -Infinity });
  }
  ties.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

  // the portraits
  const portraits = parseDatedImages(fm.dated_images);
  for (const p of portraits) {
    if (p.from !== null) add(loreRangeStart(p.from), "Portrait", "teach", p.description || "A new portrait", { image: p.image });
    else if (p.to !== null) add(loreRangeEnd(p.to), "Portrait", "teach", "Portrait dated up to " + loreDateValueText(p.to), { image: p.image });
  }

  // one line per fact: the same event written twice (a log and a period saying the same) is shown once
  const seen = new Set();
  const list = events.filter((e) => { const k = e.ord + "|" + e.kind + "|" + e.text; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((e, i) => ({ ...e, seq: i })).sort((a, b) => a.ord - b.ord || a.seq - b.seq).map((e, i) => ({ ...e, index: i }));
  const years = list.map((e) => e.year);
  return {
    id, name: node.name, born: born ? born.year : null, died: died ? died.year : null,
    events: list, ties, lanes, roles, portraits, cover: flat(fm.cover_image)[0] || "", fm,
    minYear: years.length ? Math.min(...years) : null, maxYear: years.length ? Math.max(...years) : null,
  };
}

// The index of the event in force in a year: the last one on or before it, or -1 when the year is before them all.
function activeEvent(events, year) {
  let at = -1;
  events.forEach((e, i) => { if (e.year <= year) at = i; });
  return at;
}
// The year of the event before (dir -1) or after (dir +1) a year; the first or last year at the ends.
function stepYear(events, year, dir) {
  if (!events.length) return year;
  if (dir < 0) { const before = events.filter((e) => e.year < year); return (before.length ? before[before.length - 1] : events[0]).year; }
  return (events.find((e) => e.year > year) || events[events.length - 1]).year;
}
// One entry of the ties list in a year: the way they are tied then (the latest dated one, else the strongest plain
// one), or null when no tie of theirs holds that year.
function tieInYear(tie, year) {
  const live = [];
  for (const en of tie.entries) {
    if (!en.spans.length) { if (year === null || en.born == null || en.born <= year) live.push({ en, s: -Infinity }); continue; }
    const hit = en.spans.filter((sp) => spanInYear(sp, year));
    if (hit.length) live.push({ en, s: Math.max(...hit.map((sp) => sp.s)) });
  }
  if (!live.length) return null;
  const dated = live.filter((x) => finite(x.s));
  const pick = dated.length ? dated.reduce((a, b) => (b.s > a.s ? b : a)) : live.slice().sort((a, b) => KIND_PRIORITY.indexOf(a.en.kind) - KIND_PRIORITY.indexOf(b.en.kind))[0];
  return { id: tie.id, name: tie.name, chip: pick.en.words.chip, tone: pick.en.words.tone, since: finite(pick.s) ? yearOfOrdinal(pick.s) : null, all: live.map((x) => x.en.words.chip) };
}
const tiesInYear = (model, year) => model.ties.map((t) => tieInYear(t, year)).filter(Boolean);
// The factions belonged to in a year, and since when (the year the spell began, or null when it is undated).
function factionsInYear(model, year) {
  const out = [];
  for (const lane of model.lanes) {
    const sp = lane.spans.find((x) => spanInYear(x, year));
    if (sp) out.push({ id: lane.id, name: lane.name, since: finite(sp.s) ? yearOfOrdinal(sp.s) : null });
  }
  return out;
}
// "Ghost of the Chancellery": the titles held in a year (from `faction_roles`), else plain membership.
function roleInYear(model, year) {
  if (model.born !== null && year < model.born) return "Before birth, in " + model.born;
  if (model.died !== null && year > model.died) return "Died in " + model.died;
  const held = model.roles.filter((r) => r.s <= yearEnd(year) && r.e >= yearStart(year)).sort((a, b) => b.s - a.s);
  if (held.length) return held.slice(0, 2).map((r) => (r.title ? r.title + " of " : "Member of ") + r.name).join(" · ");
  const f = factionsInYear(model, year);
  return f.length ? "Member of " + f.slice(0, 2).map((x) => x.name).join(" and ") : "";
}
// Where a moment falls on the scrubber's axis, 0 to 1 (open ends sit on the edges).
function axisFraction(model, ordinal) {
  const lo = model.minYear, span = Math.max(1, model.maxYear - lo);
  if (ordinal === -Infinity) return 0;
  if (ordinal === Infinity) return 1;
  return Math.max(0, Math.min(1, (ordinal / 10000 - lo) / span));
}
const yearFraction = (model, year) => axisFraction(model, yearStart(year));
// The bars of one lane, in percent of the axis.
function laneBars(model, lane) {
  return lane.spans.map((sp) => {
    const a = axisFraction(model, sp.s), b = axisFraction(model, sp.e === Infinity ? Infinity : Math.min(sp.e, yearStart(model.maxYear) + 9999));
    const width = Math.max(0.8, (b - a) * 100);
    // a bar that starts on the last year keeps its minimum width inside the axis instead of running past it
    return { left: Math.min(a * 100, 100 - width), width, from: yearOfOrdinal(sp.s), open: sp.e === Infinity, undated: !lane.dated, start: sp.s };
  });
}
const axisLabels = (model) => {
  const lo = model.minYear, hi = model.maxYear, span = hi - lo;
  return span < 3 ? [lo, hi].filter((v, i, a) => a.indexOf(v) === i) : [0, 1, 2, 3].map((i) => Math.round(lo + span * i / 3));
};

module.exports = {
  VIEW_TYPE,
  activeEvent, axisLabels, factionsInYear, laneBars, lifeModel, mergeSpans, ordinalText, portraitForYear, roleInYear,
  spanInYear, stepYear, tieSpans, tiesInYear, yearFraction,
  azurLife: null,
};

// ---------- the view ----------

function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const catOf = (fm) => { const c = flat(fm && fm.category)[0]; return c ? String(c) : ""; };
  const motionAllowed = () => {
    try {
      if (document.body.classList.contains("lb2-still")) return false;
      return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (e) { return true; }
  };

  class LifeView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.file = "";
      this.model = null;
      this.graph = null;
      this.year = null;
      this.rows = null;
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return this.model ? "Life of " + this.model.name : "Life of…"; }
    getIcon() { return "hourglass"; }
    getState() { return { ...super.getState?.(), file: this.file }; }
    async setState(state, result) {
      if (state && typeof state.file === "string" && state.file) {
        const changed = state.file !== this.file;
        this.file = state.file;
        if (changed) this.year = null;
        if (changed && this.built) this.rebuild();
      }
      if (super.setState) await super.setState(state, result);
    }
    setFile(path) { this.file = path; this.year = null; this.rebuild(); }

    async onOpen() {
      this.built = true;
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-wg", "azur-life");
      this.bodyEl = root.createDiv({ cls: "azur-life-shell" });
      const refresh = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.rebuild(), 900); };
      this.registerEvent(app.metadataCache.on("changed", refresh));
      this.registerEvent(app.vault.on("delete", refresh));
      this.registerEvent(app.vault.on("rename", refresh));
      try {
        const af = plugin.azurFocus;
        if (af && typeof af.onChange === "function") this.register(af.onChange(() => { clearTimeout(this.focusTimer); this.focusTimer = setTimeout(() => this.refreshPictures(), 500); }));
      } catch (e) { console.error("Lorebook Life of: focus listener failed", e); }
      this.rebuild();
    }
    async onClose() { clearTimeout(this.timer); clearTimeout(this.focusTimer); clearTimeout(this.scrollTimer); }

    refresh() { this.rebuild(); }

    // ----- data -----
    rebuild() {
      clearTimeout(this.scrollTimer);
      const scope = azurScope(plugin.settings, this.file);
      const entries = [];
      for (const f of app.vault.getMarkdownFiles()) {
        if (!scope(f.path)) continue;
        const c = app.metadataCache.getFileCache(f), fm = c && c.frontmatter;
        if (!azurIsEntryFm(fm) || !azurFmVisible(fm)) continue;
        entries.push({ path: f.path, name: f.basename, category: catOf(fm), type: String(fm.type || ""), fm });
      }
      const resolve = (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path;
      this.graph = buildWorldGraph(entries, resolve, { showUnresolved: false });
      const events = azurLoreGraph(entries, resolve).incoming(this.file, "participants").filter(azurIsHistoricalEvent);
      this.model = lifeModel(this.graph, this.file, { resolve, events });
      try { this.leaf.updateHeader?.(); } catch (e) { /* the tab keeps its old title until the next redraw */ }
      const m = this.model;
      if (m && m.minYear !== null) this.year = this.year === null ? m.maxYear : Math.max(m.minYear, Math.min(m.maxYear, this.year));
      else this.year = null;
      this.render();
      this.apply(true);
    }
    pathOf(link, from) { return link ? app.metadataCache.getFirstLinkpathDest(targetOf(link), from)?.path || "" : ""; }
    srcOf(link, from) {
      const dest = link && app.metadataCache.getFirstLinkpathDest(targetOf(link), from);
      return dest ? app.vault.getResourcePath(dest) : "";
    }
    // a portrait picture, with the focus the plugin keeps for faces
    setImage(img, link, fm, from) {
      const src = this.srcOf(link, from);
      if (!src) { img.removeAttribute("src"); img.dataset.link = ""; return false; }
      if (img.dataset.link !== link) { img.src = src; img.dataset.link = link; }
      try {
        const focus = plugin.azurFocus, pic = { ...fm, cover_image: link };
        if (focus) {
          const p = focus.get(pic, from);
          if (p) img.style.objectPosition = p.x + "% " + p.y + "%";
          Promise.resolve(focus.ensure(pic, from)).catch(() => {});
        }
      } catch (e) { /* the default crop is fine */ }
      return true;
    }
    refreshPictures() { if (this.model) this.apply(true); }

    // ----- the page -----
    btn(parent, text, fn, label, cls = "azur-wg-btn") {
      const b = parent.createEl("button", { cls, text, attr: { type: "button" } });
      if (label) b.setAttribute("aria-label", label);
      b.addEventListener("click", fn);
      return b;
    }
    openNote(commandId) {
      const file = app.vault.getAbstractFileByPath(this.file);
      if (!(file instanceof obsidian.TFile) || !azurPathVisible(file.path)) return;
      const ws = app.workspace;
      Promise.resolve(ws.getLeaf("tab").openFile(file)).then(() => {
        const cmd = commandId && plugin.hubCommands && plugin.hubCommands.get(commandId);
        if (!cmd) return;
        if (typeof cmd.checkCallback === "function") cmd.checkCallback(false); else if (typeof cmd.callback === "function") cmd.callback();
      }).catch((e) => console.error("Lorebook Life of: open failed", e));
    }
    addPortrait() {
      const file = app.vault.getAbstractFileByPath(this.file);
      // without the entry form (or an entry it cannot edit) the note opens with the same command the page used before
      if (!plugin.azurEntryForm?.canEdit(file)) return this.openNote("edit-entry");
      plugin.azurEntryForm.edit(file, { datedPortraitYear: this.year }).catch((e) => console.error("Lorebook Life of: portrait editor failed", e));
    }
    addEvent() {
      if (!azurPathVisible(this.file)) return;
      if (!plugin.azurEntryForm) return this.openNote("edit-relationship-history");
      plugin.azurEntryForm.open({
        type: "History", category: "Historical Event", historySource: this.file,
        values: { start: loreDateValueText(this.year), participants: [`[[${this.file.replace(/\.md$/i, "")}]]`] },
        onCreated: () => this.refresh(),
      });
    }
    openLocalGraph() {
      const ws = app.workspace;
      Promise.resolve(ws.getLeaf("tab").setViewState({ type: "azur-localgraph", active: true, state: { focus: this.file } }))
        .catch((e) => console.error("Lorebook Life of: local graph failed", e));
    }

    render() {
      const root = this.bodyEl, m = this.model;
      root.empty();
      this.rows = null;
      const bar = root.createEl("header", { cls: "azur-wg-toolbar azur-view-bar" });
      bar.createEl("h2", { cls: "azur-wg-title azur-view-title", text: m ? "Life of " + m.name : "Life of…" });
      if (!m) {
        const none = root.createDiv({ cls: "azur-life-empty-page" });
        none.createDiv({ text: "No character available for this view." });
        return;
      }
      this.btn(bar, "Open the page", () => this.openNote(), "Open this character's note");
      if (plugin.hubCommands && plugin.hubCommands.has("open-local-graph")) this.btn(bar, "Show in the local graph", () => this.openLocalGraph(), "Show this character in the local graph");

      const body = root.createDiv({ cls: "azur-life-body" });
      const left = body.createEl("aside", { cls: "azur-life-left", attr: { "aria-label": m.name + " in the selected year" } });
      const centre = body.createEl("section", { cls: "azur-life-centre", attr: { "aria-label": "The life line" } });
      const right = body.createEl("aside", { cls: "azur-life-right", attr: { "aria-label": "Factions" } });
      const scrub = root.createDiv({ cls: "azur-life-scrub" });
      azurFoldViewHeader(this, plugin, root, bar, { panels: [scrub] });
      const R = this.rows = { centre, scrub, ties: new Map(), members: new Map(), events: [], bars: [] };

      // left: the year, the role, the portrait, the ties
      left.createDiv({ cls: "azur-life-eyebrow", text: "In the year" });
      R.year = left.createDiv({ cls: "azur-life-year" });
      R.role = left.createDiv({ cls: "azur-life-role" });
      R.pic = left.createDiv({ cls: "azur-life-pic" });
      R.imgs = [R.pic.createEl("img", { cls: "azur-life-img", attr: { alt: m.name } }), R.pic.createEl("img", { cls: "azur-life-img", attr: { alt: m.name } })];
      R.front = 0;
      R.empty = R.pic.createEl("button", { cls: "azur-life-picempty", attr: { type: "button", "aria-label": "Add a portrait for this year" } });
      R.empty.createSpan({ cls: "azur-life-lab", text: "No portrait yet" });
      R.empty.createSpan({ cls: "azur-life-addline", text: "Add one for this year" });
      R.empty.addEventListener("click", () => this.addPortrait());
      R.cap = left.createDiv({ cls: "azur-life-lab azur-life-cap" });
      left.createEl("h3", { cls: "azur-life-h", text: "Ties this year" });
      R.tieList = left.createDiv({ cls: "azur-life-list" });
      for (const t of m.ties) {
        const row = R.tieList.createDiv({ cls: "azur-life-row azur-life-tie is-off" });
        const img = row.createEl("img", { cls: "azur-life-thumb", attr: { alt: "" } });
        row.createSpan({ cls: "azur-life-rowname", text: t.name });
        const chip = row.createSpan({ cls: "azur-life-chip" });
        R.ties.set(t.id, { row, img, chip });
      }
      R.noTies = left.createDiv({ cls: "azur-life-none", text: "No ties recorded yet." });

      // the life line
      const line = centre.createDiv({ cls: "azur-life-line" });
      if (!m.events.length) {
        const e = line.createEl("button", { cls: "azur-life-picempty azur-life-nothing", attr: { type: "button" } });
        e.createSpan({ cls: "azur-life-lab", text: "Nothing dated yet" });
        e.createSpan({ cls: "azur-life-addline", text: "Add something that happened to " + m.name });
        e.addEventListener("click", () => this.addEvent());
      }
      for (const ev of m.events) {
        const b = line.createEl("button", { cls: "azur-life-ev", attr: { type: "button", "aria-label": "Go to " + ev.year + ": " + ev.text } });
        b.dataset.tone = ev.tone;
        b.createSpan({ cls: "azur-life-evyear", text: String(ev.year) });
        b.createSpan({ cls: "azur-life-dotcol" }).createSpan({ cls: "azur-life-dot" });
        const card = b.createSpan({ cls: "azur-life-card" });
        if (ev.image && this.srcOf(ev.image, m.id)) {
          const th = card.createEl("img", { cls: "azur-life-thumb is-event", attr: { alt: "" } });
          this.setImage(th, ev.image, m.fm, m.id);
        }
        const words = card.createSpan({ cls: "azur-life-words" });
        words.createSpan({ cls: "azur-life-kind", text: ev.kind + (/^\d{4}-/.test(ev.date) ? " · " + ev.date : "") });
        words.createSpan({ cls: "azur-life-evtext", text: ev.text });
        b.addEventListener("click", () => this.setYear(ev.year));
        R.events.push(b);
      }

      // right: the gantt and the factions of the year
      right.createEl("h3", { cls: "azur-life-h", text: "Joined and left" });
      if (m.lanes.length && m.minYear !== null) {
        const axis = right.createDiv({ cls: "azur-life-axis" });
        for (const y of axisLabels(m)) axis.createSpan({ text: String(y) });
        const gantt = right.createDiv({ cls: "azur-life-gantt" });
        gantt.style.height = m.lanes.length * 34 + "px";
        m.lanes.forEach((lane, i) => {
          const el = gantt.createDiv({ cls: "azur-life-lane" });
          el.style.top = i * 34 + "px";
          const bars = laneBars(m, lane);
          for (const b of bars) {
            const bar = el.createSpan({ cls: "azur-life-bar" + (b.open ? " is-open" : "") + (b.undated ? " is-undated" : ""), attr: { title: lane.name } });
            bar.style.left = b.left + "%"; bar.style.width = b.width + "%";
            R.bars.push({ el: bar, start: b.start });
          }
          const label = el.createSpan({ cls: "azur-life-lanename", text: lane.name.replace(/^The /, "") });
          label.style.left = Math.min(bars[0].left + 1, 62) + "%";
        });
        R.now = gantt.createDiv({ cls: "azur-life-now" });
      } else right.createDiv({ cls: "azur-life-none is-on", text: "No dated faction memberships." });
      R.memberHead = right.createEl("h3", { cls: "azur-life-h azur-life-h2" });
      R.memberList = right.createDiv({ cls: "azur-life-list" });
      for (const lane of m.lanes) {
        const row = R.memberList.createDiv({ cls: "azur-life-row azur-life-member is-off" });
        row.createSpan({ cls: "azur-life-fdot" });
        row.createSpan({ cls: "azur-life-rowname", text: lane.name });
        R.members.set(lane.id, { row, since: row.createSpan({ cls: "azur-life-lab" }) });
      }
      R.noMembers = right.createDiv({ cls: "azur-life-none", text: "No faction yet." });
      const add = right.createEl("button", { cls: "azur-life-add", text: "Add something that happened to " + m.name, attr: { type: "button" } });
      add.addEventListener("click", () => this.addEvent());

      // the scrubber
      R.prev = this.btn(scrub, "Earlier", () => this.setYear(stepYear(m.events, this.year, -1)), "Previous event");
      const mid = scrub.createDiv({ cls: "azur-life-scrubmid" });
      const ticks = mid.createDiv({ cls: "azur-life-ticks" });
      for (const ev of m.events) { const t = ticks.createSpan({ cls: "azur-life-tick" }); t.dataset.tone = ev.tone; t.style.left = yearFraction(m, ev.year) * 100 + "%"; }
      R.range = mid.createEl("input", { cls: "azur-life-range", attr: { type: "range", "aria-label": "Year", step: "1" } });
      if (m.minYear !== null) { R.range.min = String(m.minYear); R.range.max = String(m.maxYear); }
      R.range.disabled = m.minYear === null || m.minYear === m.maxYear;
      R.range.addEventListener("input", () => this.setYear(Math.round(Number(R.range.value))));
      R.next = this.btn(scrub, "Later", () => this.setYear(stepYear(m.events, this.year, 1)), "Next event");
      if (m.minYear === null) { R.prev.disabled = true; R.next.disabled = true; }
    }

    setYear(y) {
      if (!this.model || this.model.minYear === null) return;
      this.year = Math.max(this.model.minYear, Math.min(this.model.maxYear, y));
      this.apply(false);
    }

    // everything that follows the year; the stylesheet eases each change
    apply(quiet) {
      const m = this.model, R = this.rows;
      if (!m || !R) return;
      const year = this.year;
      R.year.setText(year === null ? "" : String(year));
      R.role.setText(year === null ? "" : roleInYear(m, year));
      if (year !== null) R.range.value = String(year);
      // the portrait: a new picture fades in over the old one
      const pick = portraitForYear(m.fm, year);
      const next = R.imgs[1 - R.front], cur = R.imgs[R.front];
      let shown = false;
      if (pick.image) {
        if (cur.dataset.link === pick.image && cur.classList.contains("is-front")) shown = true;
        else if (this.setImage(next, pick.image, m.fm, m.id)) {
          next.classList.add("is-front"); cur.classList.remove("is-front"); R.front = 1 - R.front; shown = true;
        }
      }
      if (!shown) R.imgs.forEach((i) => i.classList.remove("is-front"));
      R.empty.classList.toggle("is-on", !shown);
      R.cap.setText(pick.caption);
      // the ties
      const live = new Map(tiesInYear(m, year).map((t) => [t.id, t]));
      for (const [id, rec] of R.ties) {
        const t = live.get(id);
        rec.row.classList.toggle("is-off", !t);
        if (!t) continue;
        rec.chip.setText(t.chip);
        rec.chip.dataset.tone = t.tone;
        if (t.all.length > 1) rec.chip.setAttribute("title", t.all.join(", ")); else rec.chip.removeAttribute("title");
        const node = this.graph && this.graph.nodes.get(id), link = node ? portraitForYear(node.fm, year).image : "";
        if (!(link && this.setImage(rec.img, link, node.fm, id))) { rec.img.removeAttribute("src"); rec.img.dataset.link = ""; }
        rec.img.classList.toggle("is-blank", !rec.img.getAttribute("src"));
      }
      R.noTies.classList.toggle("is-on", live.size === 0);
      // the factions
      const inFac = new Map(factionsInYear(m, year).map((f) => [f.id, f]));
      for (const [id, rec] of R.members) {
        const f = inFac.get(id);
        rec.row.classList.toggle("is-off", !f);
        if (f) rec.since.setText(f.since !== null ? "since " + f.since : "");
      }
      R.noMembers.classList.toggle("is-on", inFac.size === 0);
      R.memberHead.setText(year === null ? "Faction memberships" : "In " + year + " " + m.name + " belongs to");
      if (R.now) R.now.style.left = yearFraction(m, year) * 100 + "%";
      for (const b of R.bars) b.el.classList.toggle("is-future", finite(b.start) && yearOfOrdinal(b.start) > year);
      // the life line: the event in force is raised, the later ones fall back
      const at = activeEvent(m.events, year);
      R.events.forEach((b, i) => {
        b.classList.toggle("is-active", i === at);
        b.classList.toggle("is-later", i > at);
        if (i === at) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
      });
      R.prev.disabled = year === null || year <= m.minYear;
      R.next.disabled = year === null || year >= m.maxYear;
      if (at >= 0 && R.events[at]) this.reveal(R.events[at], quiet);
    }
    // bring the active event to the middle of the line
    reveal(el, quiet) {
      const c = this.rows.centre;
      clearTimeout(this.scrollTimer);
      this.scrollTimer = setTimeout(() => {
        try {
          const top = el.offsetTop - c.clientHeight / 2 + el.offsetHeight / 2;
          c.scrollTo({ top: Math.max(0, top), behavior: quiet || !motionAllowed() ? "auto" : "smooth" });
        } catch (e) { /* the line stays where it is */ }
      }, quiet ? 0 : 30);
    }
  }
  return LifeView;
}

// ---------- registration ----------

function azurLife(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const View = defineView(plugin);
  plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
  const isCharacter = (file) => {
    if (!file || file.extension !== "md" || !azurPathVisible(file.path)) return false;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    return azurIsEntryFm(fm) && /^character$/i.test(catOf(fm));
  };
  const catOf = (fm) => { const c = flat(fm && fm.category)[0]; return c ? String(c) : ""; };
  const open = async (file) => {
    try {
      const ws = app.workspace;
      let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) {
        leaf = ws.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { file: file.path } });
      } else if (leaf.view instanceof View) leaf.view.setFile(file.path);
      await ws.revealLeaf(leaf);
    } catch (e) { console.error("Lorebook Life of: open failed", e); }
  };
  plugin.addCommand({ id: "open-life-of", name: "Life of this character", checkCallback: (checking) => {
    const f = app.workspace.getActiveFile();
    if (!isCharacter(f)) return false;
    if (!checking) open(f);
    return true;
  } });
  plugin.registerEvent(app.workspace.on("file-menu", (menu, file) => {
    if (file instanceof obsidian.TFile && isCharacter(file)) menu.addItem((item) => item.setTitle("Show the life of…").setIcon("hourglass").onClick(() => open(file)));
  }));
}

azurLife.helpers = module.exports;
module.exports.azurLife = azurLife;
