"use strict";

const { azurLoreDateText, loreDateValueText, loreRangeEnd, loreRangeStart } = require("./calendar");
const { azurFmVisible, azurHideSecretsFor, azurMayChange, azurPathVisible } = require("./privacy-model");
const { readSummary } = require("./note-text");
const { azurIsEntryFm, azurIsItemCategory, azurScope } = require("./world-scope");
const { azurFoldViewHeader } = require("./view-controls");
const { azurBroadcastFocus, azurFocusLink } = require("./focus-link");
const { buildWorldGraph, flat, targetOf } = require("./world-graph-model");
const { portraitForYear } = require("./life-of");

// ---------- Provenance of an item ----------
// One Item entry read as a chain of hands: who held it, from when to when, and how it passed on, on a year axis with a
// scrubber. Nothing here is stored a second time. The chain is derived from how the notes already record ownership:
//   * the Item's `owners` links (the people who held it), and
//   * the Item's `relationship_periods` lines of the form `owners 0650..0675 [[Shah]]` (the years they held it), which the
//     relationship editor writes (see relationship-history.js, entry-editor.js "itemOwner" / prepareItemUpdates).
// The world graph already joins the two: an `owners` tie from the item to a person carries `periods` [{ from, to }].
// Each period is one hand. An owner linked with no period at all is listed apart ("no dates"): it cannot be placed on a
// year axis. Words written after an owner link in the note (`[[Shah]] a gift`) are read as the "how".
//
// There is no stored "how" or "written in" field for ownership, so both are worked out and said to be (see HOW_WORDS):
//   * how: the words after the owner link when they name a kind of hand-over (gift, stolen, lost, found, inherited, sold,
//     lent, won, seized, made); otherwise "origin" for the first hand, "found" for a hand that comes after a gap
//     (nobody is known to hold it between), and "passed on" for the rest. A how that is not written is `said: false`.
//   * written in: the Item's own note, where the dates live; also the person's note when they list the item under
//     `items`, because the hand-over then shows on both pages.
//   * sure: "written down" when the date of the hand-over is a date a note states (the new hand's own start, or the end
//     of the hand before); "guessed" when no note dates it (an unknown start, or a gap, which nothing writes).
// A hand-over that touches a hidden entry is never shown: hidden people are not in the graph, so their hand is time
// "unknown". Display only: this file never writes to a note. "Add a hand-over" opens the existing entry editor.
const VIEW_TYPE = "azur-provenance";

// ---------- pure helpers (the tests use them) ----------

const yearOfOrdinal = (o) => Math.floor(o / 10000);
const yearStart = (y) => y * 10000;
const yearEnd = (y) => y * 10000 + 9999;
const finite = (n) => Number.isFinite(n);
const nameOfPath = (p) => String(p || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "");
// 6110000 and 6119999 are the year 611; anything finer reads as a date
function ordinalText(o) {
  const y = yearOfOrdinal(o), rest = o - y * 10000;
  return rest === 0 || rest === 9999 ? String(y) : azurLoreDateText({ year: y, month: Math.floor(rest / 100), day: rest % 100 });
}
// -Infinity sorts first and Infinity last, without the NaN of subtracting them
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The kinds of hand-over: the words in the note that name one, the label and the tone (a colour family in the styles).
// Order matters: the first kind whose words appear wins.
const HOW = {
  origin: { label: "origin", tone: "kin" },
  made: { label: "made", tone: "kin" },
  gift: { label: "gift", tone: "heart" },
  theft: { label: "theft", tone: "alert" },
  seized: { label: "seized", tone: "alert" },
  lost: { label: "lost", tone: "muted" },
  found: { label: "found", tone: "friend" },
  inherited: { label: "inherited", tone: "teach" },
  sale: { label: "sale", tone: "rival" },
  loan: { label: "loan", tone: "rival" },
  won: { label: "won", tone: "rival" },
  passed: { label: "passed on", tone: "teach" },
};
const HOW_WORDS = [
  ["theft", /\b(stole|stolen|steal|theft|thief|robbed|pilfered|filched)\b/i],
  ["seized", /\b(seiz\w*|confiscat\w*|captur\w*|looted|plunder\w*|spoils)\b/i],
  ["lost", /\b(lost|mislaid|misplaced|dropped)\b/i],
  ["found", /\b(found|discovered|unearthed|recovered|came across)\b/i],
  ["gift", /\b(gift|gifted|gave|given|present|bestowed)\b/i],
  ["inherited", /\b(inherit\w*|heir|bequeath\w*|bequest|handed down|passed down)\b/i],
  ["sale", /\b(bought|sold|purchas\w*|traded|bargain\w*|sale)\b/i],
  ["loan", /\b(loan\w*|lent|borrow\w*)\b/i],
  ["won", /\b(won|prize|wager\w*|gambl\w*)\b/i],
  ["made", /\b(made|crafted|forged|built|created|commissioned|carved)\b/i],
];
// The kind of hand-over the words after an owner link name, or "" when they name none.
function howFromWords(text) {
  const words = String(text || "");
  const hit = HOW_WORDS.find(([, re]) => re.test(words));
  return hit ? hit[0] : "";
}
const howOf = (key, said) => ({ key, label: HOW[key].label, tone: HOW[key].tone, said });

// Does a person's note list the item under `items`? Then the hand-over shows on their page too.
function listsItem(person, itemId, itemName, resolve) {
  return flat(person.fm && person.fm.items).some((link) => {
    const target = targetOf(link);
    const path = resolve ? resolve(target, person.id) : null;
    return path ? path === itemId : nameOfPath(target).toLowerCase() === String(itemName).toLowerCase();
  });
}

// Every hand an item has passed through, in order, with the gaps between them, from the world graph.
//   graph: buildWorldGraph(entries, resolve) over the entries the viewer may see
//   opts.resolve(target, sourcePath) finds a note path from a link (without it, names are matched)
//   opts.now: a year the chain is read up to; a last hand that ended before it leaves the item unaccounted for since.
// Returns null for anything that is not a visible Item.
function provenanceModel(graph, id, opts = {}) {
  const node = graph && graph.nodes.get(id);
  if (!node || node.unresolved || !azurIsItemCategory(node.category) || !azurFmVisible(node.fm)) return null;
  const fm = node.fm || {};
  const raw = [], undated = [], seenUndated = new Set();
  let seq = 0;
  for (const { to, edge } of graph.adj.get(id) || []) {
    const other = graph.nodes.get(to);
    if (!other || other.unresolved || to === id || !azurFmVisible(other.fm)) continue;
    for (const tie of edge.ties || []) {
      if (tie.key !== "owners" || tie.from !== id) continue;
      const person = { id: to, name: other.name, fm: other.fm || {} };
      const periods = (tie.periods || []).filter((p) => (p.from ?? null) !== null || (p.to ?? null) !== null);
      if (!periods.length && !seenUndated.has(to)) { seenUndated.add(to); undated.push({ id: to, name: other.name }); }
      for (const p of periods) {
        raw.push({
          id: to, name: other.name, fm: person.fm, seq: seq++, words: String(tie.text || "").trim(),
          from: p.from ?? null, to: p.to ?? null, start: loreRangeStart(p.from), end: loreRangeEnd(p.to),
          also: listsItem(person, id, node.name, opts.resolve),
        });
      }
    }
  }
  undated.sort((a, b) => a.name.localeCompare(b.name));
  raw.sort((a, b) => cmp(a.start, b.start) || cmp(a.end, b.end) || a.name.localeCompare(b.name) || a.seq - b.seq);

  // A hand with no written end holds the item until the next hand's start; the last one holds it still.
  raw.forEach((h, i) => {
    h.effEnd = h.end;
    h.handedYear = null;
    if (h.end === Infinity) {
      const next = raw.slice(i + 1).find((n) => finite(n.start) && n.start > h.start);
      if (next) { h.effEnd = next.start - 1; h.handedYear = yearOfOrdinal(next.start); }
    }
  });

  // The segments: hands in order, with a gap wherever nobody is known to hold the item for at least a day.
  const segments = [];
  let reach = -Infinity;
  const gapAt = (from, to) => ({ kind: "gap", start: from + 1, end: to - 1, startOrd: from, endOrd: to });
  raw.forEach((h) => {
    if (segments.length && finite(reach) && finite(h.start) && h.start > reach + 1) segments.push(gapAt(reach, h.start));
    segments.push({ kind: "hand", hand: h, start: h.start, end: h.effEnd });
    reach = Math.max(reach, h.effEnd);
  });
  const now = Number.isFinite(opts.now) ? opts.now : null;
  if (segments.length && now !== null && finite(reach) && yearOfOrdinal(reach) < now) {
    segments.push({ kind: "gap", start: reach + 1, end: Infinity, startOrd: reach, endOrd: Infinity });
  }

  // fill in each segment's years, who held it before, how it passed and how sure that is
  let before = null, afterGap = false;
  segments.forEach((s, i) => {
    s.index = i;
    const prev = segments[i - 1];
    const prevEnd = prev ? (prev.kind === "gap" ? prev.endOrd : prev.end) : -Infinity;
    if (s.kind === "gap") {
      s.startYear = yearOfOrdinal(s.startOrd);
      s.endYear = finite(s.endOrd) ? yearOfOrdinal(s.endOrd) : null;
      s.name = "Unknown hands";
      s.id = "";
      s.from = before ? before.name : "";
      s.how = howOf("lost", false);
      s.written = false;
      s.label = finite(s.endOrd) ? ordinalText(s.startOrd) + " to " + ordinalText(s.endOrd) : "since " + ordinalText(s.startOrd);
      s.note = "Nothing written";
      afterGap = true;
      before = { name: s.name };
      return;
    }
    const h = s.hand;
    s.id = h.id; s.name = h.name; s.fm = h.fm;
    const startKnown = finite(s.start), endKnown = h.to !== null && finite(h.end);
    // when it changed hands: this hand's own start, else the end of the hand before; a year nobody writes is a guess
    const handover = startKnown ? s.start : prev && finite(prevEnd) ? prevEnd + 1 : null;
    s.written = startKnown || !!(prev && prev.kind === "hand" && prev.hand.to !== null && finite(prevEnd));
    s.startYear = handover === null ? null : yearOfOrdinal(handover);
    s.endYear = endKnown ? yearOfOrdinal(h.end) : h.handedYear;
    s.from = i === 0 ? "" : before.name;
    const said = howFromWords(h.words);
    s.how = said ? howOf(said, true) : i === 0 ? howOf("origin", false) : afterGap ? howOf("found", false) : howOf("passed", false);
    s.label = (s.startYear === null ? "?" : String(s.startYear)) + " to " + (s.endYear === null ? "now" : String(s.endYear));
    s.note = h.also ? { name: node.name, also: h.name } : { name: node.name, also: "" };
    afterGap = false;
    before = h;
  });

  const years = segments.flatMap((s) => [s.startYear, s.endYear]).filter((y) => y !== null && y !== undefined);
  if (now !== null && segments.length) years.push(now);
  const minYear = years.length ? Math.min(...years) : null, maxYear = years.length ? Math.max(...years) : null;
  const people = new Set(raw.map((h) => h.id));
  const gaps = segments.filter((s) => s.kind === "gap").map((s) => s.label);
  const made = loreDateValueText(fm.start);
  return {
    id, name: node.name, fm, category: node.category, made: made || "", segments, hands: raw, undated,
    minYear, maxYear, people: people.size, gaps, cover: flat(fm.cover_image)[0] || "",
    steps: [...new Set(segments.map((s) => s.startYear).filter((y) => y !== null))].sort((a, b) => a - b),
  };
}

// The segment in force in a year: the latest hand that covers it, or the gap that does. -1 when nobody is known.
function segmentIndexAtYear(model, year) {
  if (!model || year === null || year === undefined) return -1;
  let at = -1;
  model.segments.forEach((s, i) => { if (s.start <= yearEnd(year) && s.end >= yearStart(year)) at = i; });
  return at;
}
// Who held it in a year: { segment, hand } with the person, or { segment, hand: null } for a gap, or null before the chain
// begins or after it ends.
function holderAtYear(model, year) {
  const i = segmentIndexAtYear(model, year);
  if (i < 0) return null;
  const segment = model.segments[i];
  return { segment, hand: segment.kind === "hand" ? segment.hand : null, index: i };
}
// Where a year falls along the chain, 0 to 1: the hands share the width equally, and a year sits inside its own hand.
function yearFraction(model, year) {
  const n = model.segments.length;
  if (!n) return 0;
  const i = segmentIndexAtYear(model, year);
  if (i < 0) return model.minYear !== null && year < model.minYear ? 0 : 1;
  const s = model.segments[i];
  const from = s.startYear !== null && s.startYear !== undefined ? s.startYear : model.minYear;
  const to = s.endYear !== null && s.endYear !== undefined ? s.endYear : model.maxYear;
  const t = Math.min(1, Math.max(0, (year - from) / Math.max(1, to - from)));
  return (i + t) / n;
}
// The labels along the top of the chain: the year each hand begins, then the last year or "now".
function axisMarks(model) {
  const marks = model.segments.map((s, i) => ({ at: i / model.segments.length, text: s.startYear === null || s.startYear === undefined ? "?" : String(s.startYear) }));
  const last = model.segments[model.segments.length - 1];
  if (last) marks.push({ at: 1, text: last.endYear === null || last.endYear === undefined ? "now" : String(last.endYear) });
  return marks;
}
// The year of the hand-over before (dir -1) or after (dir +1) a year; the first or last year at the ends.
function stepYear(model, year, dir) {
  const steps = model.steps;
  if (!steps.length) return year;
  if (dir < 0) { const before = steps.filter((y) => y < year); return before.length ? before[before.length - 1] : steps[0]; }
  return steps.find((y) => y > year) || Math.max(model.maxYear, steps[steps.length - 1]);
}
// One row of the ledger of hand-overs for each segment.
function ledgerRows(model) {
  return model.segments.map((s) => ({
    index: s.index, kind: s.kind, year: s.startYear === null || s.startYear === undefined ? null : s.startYear,
    from: s.index === 0 ? "(made)" : s.from, to: s.name, how: s.how, written: s.written, note: s.note, id: s.id,
  }));
}
// "The Many-Faced mask passed through 3 people" and the like, for the facts column
const handsText = (n) => n + (n === 1 ? " person" : " people");
// Every Item with at least one owner tie, for the switcher in the toolbar.
function ownedItems(graph) {
  const out = [];
  for (const node of graph.nodes.values()) {
    if (node.unresolved || !azurIsItemCategory(node.category) || !azurFmVisible(node.fm)) continue;
    const owned = (graph.adj.get(node.id) || []).some(({ to, edge }) => {
      const other = graph.nodes.get(to);
      return other && !other.unresolved && azurFmVisible(other.fm) && (edge.ties || []).some((t) => t.key === "owners" && t.from === node.id);
    });
    if (owned) out.push({ id: node.id, name: node.name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = {
  VIEW_TYPE, HOW,
  axisMarks, handsText, holderAtYear, howFromWords, ledgerRows, ordinalText, ownedItems, provenanceModel, segmentIndexAtYear,
  stepYear, yearFraction,
  azurProvenance: null,
};

// ---------- the view ----------

function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const catOf = (fm) => { const c = flat(fm && fm.category)[0]; return c ? String(c) : ""; };

  class ProvenanceView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.file = "";
      this.model = null;
      this.graph = null;
      this.items = [];
      this.year = null;
      this.rows = null;
      this.summary = "";
      this.focusPerson = "";
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return this.model ? "Provenance of " + this.model.name : "Provenance…"; }
    getIcon() { return "gem"; }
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
      root.addClass("azur-wg", "azur-prov");
      this.shell = root.createDiv({ cls: "azur-prov-shell" });
      // the frame is made once; a rebuild only refills it
      const bar = this.bar = this.shell.createEl("header", { cls: "azur-wg-toolbar azur-view-bar" });
      this.titleEl = bar.createEl("h2", { cls: "azur-wg-title azur-view-title", text: "Provenance" });
      bar.createSpan({ cls: "azur-prov-sub", text: "Every hand an item passed through" });
      bar.createSpan({ cls: "azur-prov-spacer" });
      this.switchEl = bar.createDiv({ cls: "azur-prov-switch", attr: { role: "group", "aria-label": "Item" } });
      this.stopLink = azurFocusLink(this, plugin, {
        id: "provenance", toolbar: bar, cls: "azur-wg-btn",
        onFocus: ({ path }) => { this.focusPerson = path; this.apply(true); },
        onUnlink: () => { this.focusPerson = ""; this.apply(true); },
      });
      this.openBtn = this.btn(bar, "Open the page", () => this.openNote(), "Open this item's note");
      this.bodyEl = this.shell.createDiv({ cls: "azur-prov-body" });
      this.scrubEl = this.shell.createDiv({ cls: "azur-prov-scrub" });
      azurFoldViewHeader(this, plugin, this.shell, bar, { panels: [this.scrubEl] });
      const refresh = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.rebuild(), 900); };
      this.registerEvent(app.metadataCache.on("changed", refresh));
      this.registerEvent(app.vault.on("delete", refresh));
      this.registerEvent(app.vault.on("rename", refresh));
      try {
        const af = plugin.azurFocus;
        if (af && typeof af.onChange === "function") this.register(af.onChange(() => { clearTimeout(this.focusTimer); this.focusTimer = setTimeout(() => this.apply(true), 500); }));
      } catch (e) { console.error("Lorebook Provenance: focus listener failed", e); }
      this.rebuild();
    }
    async onClose() { clearTimeout(this.timer); clearTimeout(this.focusTimer); this.stopLink?.(); }

    refresh() { this.rebuild(); }

    // ----- data -----
    rebuild() {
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
      this.model = provenanceModel(this.graph, this.file, { resolve });
      this.items = ownedItems(this.graph);
      try { this.leaf.updateHeader?.(); } catch (e) { /* the tab keeps its old title until the next redraw */ }
      const m = this.model;
      if (m && m.minYear !== null) this.year = this.year === null ? m.maxYear : Math.max(m.minYear, Math.min(m.maxYear, this.year));
      else this.year = null;
      this.render();
      this.apply(true);
      this.loadSummary();
    }
    loadSummary() {
      const m = this.model, path = this.file;
      this.summary = "";
      if (this.rows?.summary) this.rows.summary.setText("");
      const file = app.vault.getAbstractFileByPath(path);
      if (!m || !(file instanceof obsidian.TFile)) return;
      Promise.resolve(app.vault.cachedRead(file)).then((text) => {
        if (path !== this.file || !this.rows) return;
        this.summary = readSummary(azurHideSecretsFor(text, m.fm));
        this.rows.summary.setText(this.summary);
      }).catch((e) => console.error("Lorebook Provenance: could not read the note", e));
    }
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
    // the portrait of a person in a year; false when they have none, so a letter stands in
    personPicture(img, person, year) {
      const link = portraitForYear(person.fm, year).image;
      return !!link && this.setImage(img, link, person.fm, person.id);
    }

    // ----- actions -----
    btn(parent, text, fn, label, cls = "azur-wg-btn") {
      const b = parent.createEl("button", { cls, text, attr: { type: "button" } });
      if (label) b.setAttribute("aria-label", label);
      b.addEventListener("click", fn);
      return b;
    }
    openPath(path) {
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof obsidian.TFile) || !azurPathVisible(file.path)) return;
      app.workspace.getLeaf("tab").openFile(file).catch((e) => console.error("Lorebook Provenance: open failed", e));
    }
    openNote() { this.openPath(this.file); }
    // The existing entry editor, on the item's relationships: its Owner cards carry the dates (see relationship-editor.js).
    addHandover() {
      const file = app.vault.getAbstractFileByPath(this.file);
      if (!(file instanceof obsidian.TFile) || !plugin.azurEntryForm?.canEdit(file)) return;
      plugin.azurEntryForm.edit(file, { focusRelationships: true }).catch((e) => new obsidian.Notice("Could not open the entry editor: " + e.message));
    }
    mayEdit() {
      const file = app.vault.getAbstractFileByPath(this.file);
      const fm = file && app.metadataCache.getFileCache(file)?.frontmatter;
      return !!(file instanceof obsidian.TFile && plugin.azurEntryForm?.canEdit(file) && azurMayChange(fm));
    }
    switchItem(path) { if (path !== this.file) this.setFile(path); }
    setYear(y) {
      if (!this.model || this.model.minYear === null) return;
      this.year = Math.max(this.model.minYear, Math.min(this.model.maxYear, Math.round(y)));
      this.apply(false);
    }

    // ----- the page -----
    render() {
      const m = this.model, body = this.bodyEl, scrub = this.scrubEl;
      body.empty(); scrub.empty(); this.switchEl.empty();
      this.rows = null;
      this.titleEl.setText("Provenance");
      this.openBtn.disabled = !m;
      const list = this.items.slice();
      if (m && !list.some((it) => it.id === m.id)) list.push({ id: m.id, name: m.name });
      if (list.length > 6) {
        // many items: a list to choose from
        const sel = this.switchEl.createEl("select", { cls: "dropdown azur-prov-select", attr: { "aria-label": "Item" } });
        for (const it of list) sel.createEl("option", { text: it.name, value: it.id });
        sel.value = this.file;
        sel.addEventListener("change", () => this.switchItem(sel.value));
      } else if (list.length > 1) {
        for (const it of list) {
          const b = this.btn(this.switchEl, it.name, () => this.switchItem(it.id), "Show the provenance of " + it.name);
          b.setAttribute("aria-pressed", String(it.id === this.file));
          b.classList.toggle("is-on", it.id === this.file);
        }
      }
      if (!m) {
        body.createDiv({ cls: "azur-prov-empty-page", text: "No item available for this view. Open the provenance from an Item entry." });
        return;
      }
      const R = this.rows = { segs: [], rows: [] };
      const left = body.createEl("aside", { cls: "azur-prov-left", attr: { "aria-label": "The item" } });
      const centre = body.createEl("section", { cls: "azur-prov-centre", attr: { "aria-label": "Chain of hands" } });

      // left: the item, who has it in the year, the facts
      left.createDiv({ cls: "azur-prov-lab is-acc", text: "Item" });
      left.createDiv({ cls: "azur-prov-itemname", text: m.name });
      R.summary = left.createDiv({ cls: "azur-prov-summary" });
      const tile = left.createDiv({ cls: "azur-prov-tile" });
      const tileImg = tile.createEl("img", { cls: "azur-prov-tileimg", attr: { alt: m.name } });
      if (!(m.cover && this.setImage(tileImg, m.cover, m.fm, m.id))) {
        tileImg.remove();
        tile.createSpan({ cls: "azur-prov-glyph", text: (m.name.replace(/^(the|a|an)\s+/i, "")[0] || "?").toUpperCase(), attr: { "aria-hidden": "true" } });
      }
      R.nowHead = left.createEl("h3", { cls: "azur-prov-h" });
      const holder = left.createDiv({ cls: "azur-prov-holder" });
      R.holderPic = holder.createDiv({ cls: "azur-prov-pic" });
      R.holderImg = R.holderPic.createEl("img", { cls: "azur-prov-img", attr: { alt: "" } });
      R.holderMark = R.holderPic.createSpan({ cls: "azur-prov-mark" });
      const words = holder.createDiv({ cls: "azur-prov-holderwords" });
      R.holderName = words.createEl("button", { cls: "azur-prov-holdername", attr: { type: "button" } });
      R.holderName.addEventListener("click", () => { const h = holderAtYear(m, this.year)?.hand; if (h) this.openPath(h.id); });
      R.holderHow = words.createDiv({ cls: "azur-prov-holderhow" });
      R.holderWhen = words.createDiv({ cls: "azur-prov-lab" });
      left.createEl("h3", { cls: "azur-prov-h is-spaced", text: "Facts" });
      const facts = left.createDiv({ cls: "azur-prov-facts" });
      const fact = (k, v) => { const row = facts.createDiv({ cls: "azur-prov-fact" }); row.createSpan({ cls: "azur-prov-lab", text: k }); row.createSpan({ cls: "azur-prov-factval", text: v }); };
      fact("Kind", m.category || "Item");
      fact("Made", m.made || "No date written");
      fact("Hands", m.segments.some((s) => s.kind === "hand") ? handsText(m.people) : "None yet");
      fact("Gaps", m.gaps.length ? m.gaps.join(", ") : "None");
      if (m.undated.length) fact("No dates", m.undated.map((u) => u.name).join(", "));

      // centre: the chain
      centre.createEl("h3", { cls: "azur-prov-h", text: "Chain of hands" });
      if (!m.segments.length) {
        const none = centre.createDiv({ cls: "azur-prov-none" });
        none.createDiv({ text: m.undated.length ? "The owners of this item have no dates yet, so there is no chain to draw." : "Nobody is recorded as holding this item yet." });
      } else {
        const n = m.segments.length;
        const wrap = centre.createDiv({ cls: "azur-prov-chainwrap" });
        const chain = wrap.createDiv({ cls: "azur-prov-chain" });
        chain.style.setProperty("--prov-n", String(n));
        const axis = chain.createDiv({ cls: "azur-prov-axis" });
        axisMarks(m).forEach((mark, i, all) => {
          const s = axis.createSpan({ cls: "azur-prov-lab azur-prov-axismark" + (i === 0 ? " is-first" : i === all.length - 1 ? " is-last" : ""), text: mark.text });
          s.style.left = (mark.at * 100).toFixed(2) + "%";
        });
        const band = chain.createDiv({ cls: "azur-prov-band" });
        m.segments.forEach((s) => {
          const gap = s.kind === "gap";
          const b = band.createEl("button", { cls: "azur-prov-seg" + (gap ? " is-gap" : ""), attr: { type: "button", "aria-label": s.name + ", " + s.label } });
          b.dataset.tone = s.how.tone;
          if (!gap) {
            const pic = b.createDiv({ cls: "azur-prov-pic is-small" });
            const img = pic.createEl("img", { cls: "azur-prov-img", attr: { alt: "" } });
            const year = s.startYear !== null ? s.startYear : m.minYear;
            if (!this.personPicture(img, { id: s.id, fm: s.fm }, year)) { img.remove(); pic.createSpan({ cls: "azur-prov-mark", text: s.name[0] || "?" }); }
          } else b.createSpan({ cls: "azur-prov-gapmark", text: "?", attr: { "aria-hidden": "true" } });
          b.createSpan({ cls: "azur-prov-segname", text: s.name });
          b.createSpan({ cls: "azur-prov-lab azur-prov-segyears", text: s.label });
          b.addEventListener("click", () => {
            this.setYear(s.startYear !== null && s.startYear !== undefined ? s.startYear : s.endYear !== null && s.endYear !== undefined ? s.endYear : m.minYear);
            if (!gap) azurBroadcastFocus(plugin, s.id, "provenance");
          });
          R.segs.push({ el: b, seg: s });
        });
        R.now = band.createDiv({ cls: "azur-prov-nowline" });
        const transfers = chain.createDiv({ cls: "azur-prov-transfers" });
        m.segments.slice(1).forEach((s, i) => {
          const t = transfers.createSpan({ cls: "azur-prov-transfer" });
          t.dataset.tone = s.how.tone;
          t.style.left = (((i + 1) / n) * 100).toFixed(2) + "%";
          t.createSpan({ cls: "azur-prov-diamond" });
          t.createSpan({ cls: "azur-prov-lab azur-prov-transferlab", text: s.how.label });
        });

        // the ledger
        centre.createEl("h3", { cls: "azur-prov-h is-spaced", text: "Ledger of hand-overs" });
        const tw = centre.createDiv({ cls: "azur-prov-tablewrap" });
        const table = tw.createEl("table", { cls: "azur-prov-table", attr: { "aria-label": "Ledger of hand-overs" } });
        const hr = table.createEl("thead").createEl("tr");
        for (const h of ["Year", "From", "To", "How", "Written in", "Sure?"]) hr.createEl("th", { cls: "azur-prov-lab", text: h, attr: { scope: "col" } });
        const tb = table.createEl("tbody");
        ledgerRows(m).forEach((r) => {
          const tr = tb.createEl("tr", { cls: "azur-prov-row" + (r.kind === "gap" ? " is-gap" : "") });
          const y = tr.createEl("td", { cls: "azur-prov-cell is-year" });
          if (r.year === null) y.createSpan({ cls: "azur-prov-yearnone", text: "?", attr: { title: "No note dates this hand-over" } });
          else this.btn(y, String(r.year), () => this.setYear(r.year), "Show the item in " + r.year, "azur-prov-yearbtn");
          tr.createEl("td", { cls: "azur-prov-cell", text: r.from });
          tr.createEl("td", { cls: "azur-prov-cell", text: r.to });
          const how = tr.createEl("td", { cls: "azur-prov-cell" }).createSpan({ cls: "azur-prov-chip" + (r.how.said ? "" : " is-inferred"), text: r.how.label });
          how.dataset.tone = r.how.tone;
          if (!r.how.said) how.setAttribute("title", "Not written in a note: worked out from the dates");
          const note = tr.createEl("td", { cls: "azur-prov-cell is-note" });
          if (typeof r.note === "string") note.setText(r.note);
          else {
            const link = note.createEl("button", { cls: "azur-prov-notelink", text: r.note.name, attr: { type: "button" } });
            link.addEventListener("click", () => this.openNote());
            if (r.note.also) note.createSpan({ text: ", and " + r.note.also + "'s page" });
          }
          const sure = tr.createEl("td", { cls: "azur-prov-cell" }).createSpan({ cls: "azur-prov-sure " + (r.written ? "is-written" : "is-guessed"), text: r.written ? "Written down" : "Guessed" });
          sure.dataset.tone = r.written ? "friend" : "rival";
          R.rows.push({ el: tr, row: r });
        });
      }
      if (m.undated.length) {
        const u = centre.createDiv({ cls: "azur-prov-undated" });
        u.createSpan({ cls: "azur-prov-lab", text: "Owners with no dates" });
        u.createSpan({ text: m.undated.map((x) => x.name).join(", ") + ": add the years they held it and they join the chain." });
      }
      const add = centre.createDiv({ cls: "azur-prov-addrow" });
      const addBtn = this.btn(add, "Add a hand-over", () => this.addHandover(), "Add a hand-over for " + m.name, "azur-wg-btn azur-prov-add");
      addBtn.disabled = !this.mayEdit();
      add.createSpan({ cls: "azur-prov-muted", text: "A hand-over is a dated tie between the item and a person: it shows on both their pages." });

      // the scrubber
      R.yearBig = scrub.createSpan({ cls: "azur-prov-yearbig" });
      R.prev = this.btn(scrub, "Earlier", () => this.setYear(stepYear(m, this.year, -1)), "Previous hand-over");
      R.range = scrub.createEl("input", { cls: "azur-prov-range", attr: { type: "range", "aria-label": "Year", step: "1" } });
      R.next = this.btn(scrub, "Later", () => this.setYear(stepYear(m, this.year, 1)), "Next hand-over");
      scrub.createSpan({ cls: "azur-prov-hint", text: "Drag the year to see who held it then." });
      if (m.minYear !== null) { R.range.min = String(m.minYear); R.range.max = String(m.maxYear); }
      R.range.disabled = R.prev.disabled = R.next.disabled = m.minYear === null || m.minYear === m.maxYear;
      R.range.addEventListener("input", () => this.setYear(Number(R.range.value)));
    }

    // everything that follows the year; the stylesheet eases each change
    apply() {
      const m = this.model, R = this.rows;
      if (!m || !R) return;
      const year = this.year;
      R.yearBig.setText(year === null ? "" : String(year));
      R.nowHead.setText(year === null ? "Who holds it" : "In " + year + " it is with");
      const at = holderAtYear(m, year);
      const seg = at && at.segment, hand = at && at.hand;
      R.holderPic.classList.toggle("is-unknown", !hand);
      let shown = false;
      if (hand) shown = this.personPicture(R.holderImg, { id: hand.id, fm: hand.fm }, year);
      if (!shown) R.holderImg.removeAttribute("src");
      R.holderImg.classList.toggle("is-on", shown);
      R.holderMark.setText(hand ? hand.name[0] || "?" : "?");
      R.holderMark.classList.toggle("is-on", !shown);
      R.holderName.setText(hand ? hand.name : year === null ? "No one yet" : seg ? "Unknown hands" : "Not known");
      R.holderName.disabled = !hand;
      R.holderHow.setText(hand ? seg.how.label + (seg.startYear !== null ? " in " + seg.startYear : "") + (hand.words ? ": " + hand.words : "")
        : seg ? "Nothing written about who held it" : m.segments.length ? "Before the first hand or after the last" : "Nobody is recorded");
      R.holderWhen.setText(hand ? "held " + seg.label : seg ? "whereabouts unknown " + seg.label : "");
      if (R.now) R.now.style.left = (yearFraction(m, year) * 100).toFixed(2) + "%";
      for (const { el, seg: s } of R.segs) {
        const on = at && at.index === s.index;
        el.classList.toggle("is-now", !!on);
        el.classList.toggle("is-focus", !!(this.focusPerson && s.id === this.focusPerson));
        if (on) el.setAttribute("aria-current", "true"); else el.removeAttribute("aria-current");
      }
      for (const { el, row } of R.rows) el.classList.toggle("is-on", !!(at && at.index === row.index));
      if (year !== null) R.range.value = String(year);
      if (!R.range.disabled) { R.prev.disabled = year <= m.minYear; R.next.disabled = year >= m.maxYear; }
    }
  }
  return ProvenanceView;
}

// ---------- registration ----------

function azurProvenance(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const View = defineView(plugin);
  plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
  const catOf = (fm) => { const c = flat(fm && fm.category)[0]; return c ? String(c) : ""; };
  const isItem = (file) => {
    if (!file || file.extension !== "md" || !azurPathVisible(file.path)) return false;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    return azurIsEntryFm(fm) && azurIsItemCategory(catOf(fm));
  };
  const open = async (file) => {
    try {
      const ws = app.workspace;
      let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) {
        leaf = ws.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { file: file.path } });
      } else if (leaf.view instanceof View) leaf.view.setFile(file.path);
      await ws.revealLeaf(leaf);
    } catch (e) { console.error("Lorebook Provenance: open failed", e); }
  };
  plugin.addCommand({ id: "open-provenance", name: "Open provenance of this item", checkCallback: (checking) => {
    const f = app.workspace.getActiveFile();
    if (!isItem(f)) return false;
    if (!checking) open(f);
    return true;
  } });
  plugin.registerEvent(app.workspace.on("file-menu", (menu, file) => {
    if (file instanceof obsidian.TFile && isItem(file)) menu.addItem((item) => item.setTitle("Show where this item has been").setIcon("gem").onClick(() => open(file)));
  }));
}

azurProvenance.helpers = module.exports;
module.exports.azurProvenance = azurProvenance;
