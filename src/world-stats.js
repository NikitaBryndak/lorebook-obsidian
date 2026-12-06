"use strict";

const { azurLoreDate } = require("./calendar");
const { CFG } = require("./config");
const { readSummary } = require("./note-text");
const { azurFmVisible, azurHideSecretsFor, azurPathVisible } = require("./privacy-model");
const { entryRelationshipHistory, membershipLinks } = require("./relationship-history");
const { azurRelations } = require("./relations-wheel");
const { azurIsEntryFm, azurIsItemCategory, azurScope } = require("./world-scope");
const { azurEntryAsOf, azurFoldViewHeader } = require("./view-controls");
const { coverName } = require("./cover");
const { azurEntrySchema } = require("./entry-schema");
const finish = require("./world-completeness");
const { azurWanted } = require("./wanted");

// ---------- World statistics: the state of the world at a glance ----------
// A view with cards of counts: how many entries and words, how far the entries are finished, which ones have no
// summary, no ties, no cover or a link to a note that does not exist, the span of in-world years, the entries
// touched last, and the best tied. Display only: it reads the entries and never writes to a note. The sums are
// made by computeWorldStats, a pure function that the tests call. A second tab, "How finished is it", shows what each
// entry still lacks (src/world-completeness.js decides what that is) and opens the entry editor on the missing field.
const azurWorldStats = (function () {
"use strict";

const VIEW_TYPE = "azur-worldstats";
const SHOW_UNFINISHED = 12, SHOW_GAP = 8, SHOW_RECENT = 5, SHOW_BUSIEST = 8, SHOW_WANTED = 8;
const NO_CATEGORY = "No category", NO_TYPE = "No type";

// ---------- pure helpers ----------

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined || v === "" ? [] : [String(v)]);
const byName = (a, b) => String(a.name).localeCompare(String(b.name)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const pct = (done, total) => (total ? Math.round((100 * done) / total) : 0);
const noExt = (s) => String(s).replace(/\.md$/i, "");
const tail = (s) => String(s).split("/").pop();

// A note's text without its frontmatter.
function stripFrontmatter(text) {
  return String(text === null || text === undefined ? "" : text).replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
}
// The Record callout is written by the plugin, so it is not the author's words.
function stripRecord(body) {
  const out = [];
  let inRecord = false;
  for (const line of String(body === null || body === undefined ? "" : body).split(/\r?\n/)) {
    if (/^>\s*\[!azur-auto\]/i.test(line)) { inRecord = true; continue; }
    if (inRecord && /^>/.test(line)) continue;
    inRecord = false;
    out.push(line);
  }
  return out.join("\n");
}
// Words of a note body (frontmatter already taken off): the Record callout, picture embeds and comments are left
// out; a token counts when it has a letter or a digit, so a rule or a lone "#" is not a word.
function countWords(body) {
  const text = stripRecord(body).replace(/<!--[\s\S]*?-->/g, " ").replace(/%%[\s\S]*?%%/g, " ").replace(/!\[\[[^\]]*\]\]/g, " ");
  let n = 0;
  for (const t of text.split(/\s+/)) if (/[\p{L}\p{N}]/u.test(t)) n++;
  return n;
}
// "[[Folder/Note#Head|Alias]] m. 0201" and a list of such -> ["folder/note"]; lower case, without ".md"
function linkKeys(value) {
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
const isDone = (v) => v === true || (typeof v === "string" && /^(?:true|yes)$/i.test(v.trim()));
// The year of an in-world date: "0234-01-01", "0234", or a date that the YAML reader turned into a Date.
function startYear(v) {
  return azurLoreDate(v)?.year ?? null;
}
const yearText = (y) => String(y).padStart(4, "0");
// "updated" as a time in ms and as the day to show, or null
function updatedOf(v) {
  const x = Array.isArray(v) ? v[0] : v;
  if (x === null || x === undefined || x === "") return null;
  if (x instanceof Date) return Number.isFinite(x.getTime()) ? { time: x.getTime(), label: x.toISOString().slice(0, 10) } : null;
  const s = String(x).trim();
  const year = /^\d{1,4}$/.test(s) ? Number(s) : null;
  if (year !== null) {
    const label = String(year).padStart(4, "0");
    return { time: Date.parse(label + "-01-01"), label };
  }
  const time = Date.parse(s);
  if (!Number.isFinite(time)) return null;
  return { time, label: /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s };
}
function makeDebounce(fn, ms) {
  let t = null;
  const f = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
  f.cancel = () => { clearTimeout(t); t = null; };
  return f;
}
const tally = (map) => Array.from(map, ([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));

// entries: [{path, name, type, category, fm, body}], body = the note without its frontmatter.
// relKeys: the property names that hold relation links. known: a Set of lower case note paths (without ".md") and
// names that exist in the vault, to tell a link to a missing note from a link to a note that is not an entry; when
// it is left out, only the entries count as existing.
// A tie is a pair of entries joined by a link in either direction, however many properties name it.
function computeWorldStats(entries, relKeys, known) {
  const list = Array.isArray(entries) ? entries : [];
  const keys = Array.isArray(relKeys) ? relKeys : [];
  const byPath = new Map(), byBase = new Map();
  for (const e of list) {
    byPath.set(noExt(e.path).toLowerCase(), e.path);
    const b = tail(noExt(e.path)).toLowerCase(), n = String(e.name === undefined ? "" : e.name).toLowerCase();
    if (!byBase.has(b)) byBase.set(b, e.path);
    if (n && !byBase.has(n)) byBase.set(n, e.path);
  }
  const resolve = (t) => byPath.get(t) || (t.includes("/") && byBase.get(tail(t))) || byBase.get(t) || null;
  const exists = (t) => !!resolve(t) || !!(known && (known.has(t) || known.has(tail(t))));

  const types = new Map(), cats = new Map(), catDone = new Map();
  const out = new Map(), inn = new Map(), dangling = new Map(), pairs = new Set();
  let words = 0, done = 0;
  const unfinished = [], noSummary = [], noCover = [];
  const years = [], recent = [];
  for (const e of list) {
    const fm = e.fm || {}, cat = flat(e.category)[0] || NO_CATEGORY, type = String(e.type || "").trim() || NO_TYPE;
    types.set(type, (types.get(type) || 0) + 1);
    cats.set(cat, (cats.get(cat) || 0) + 1);
    words += countWords(e.body);
    const item = { path: e.path, name: e.name, category: cat };
    if (isDone(fm.complete)) { done++; catDone.set(cat, (catDone.get(cat) || 0) + 1); } else unfinished.push(item);
    if (!/\S/.test(readSummary(String(e.body === undefined || e.body === null ? "" : e.body)))) noSummary.push(item);
    if (!flat(fm.cover_image).some((x) => x.trim())) noCover.push(item);
    const date = azurLoreDate(fm.start);
    if (date) years.push({ ordinal: date.ordinal, entry: { path: e.path, name: e.name, year: date.year } });
    const u = updatedOf(fm.updated);
    if (u) recent.push({ path: e.path, name: e.name, category: cat, time: u.time, updated: u.label });
    out.set(e.path, new Set()); inn.set(e.path, new Set());
  }
  for (const e of list) {
    const gone = new Set();
    const relationKeys = azurIsItemCategory(e.category || e.fm?.category) ? keys : keys.filter((key) => key !== "owners");
    for (const key of relationKeys) for (const t of linkKeys(key === "members" ? membershipLinks(e.fm, e.category) : e.fm?.[key])) {
      const to = resolve(t);
      if (to) {
        if (to === e.path) continue;
        out.get(e.path).add(to); inn.get(to).add(e.path);
        pairs.add(e.path < to ? e.path + "\u0000" + to : to + "\u0000" + e.path);
      } else if (!exists(t)) gone.add(t);
    }
    if (gone.size) dangling.set(e.path, gone.size);
  }
  const history = entryRelationshipHistory(list, (target) => {
    const key = noExt(target).toLowerCase();
    return byPath.get(key) || (!key.includes("/") ? byBase.get(key) : null);
  });
  for (const { from, to } of history.values()) {
    out.get(from).add(to);
    inn.get(to).add(from);
    pairs.add([from, to].sort().join("\u0000"));
  }
  const degree = (p) => { const s = new Set(out.get(p)); for (const x of inn.get(p)) s.add(x); return s.size; };
  const orphans = list.filter((e) => degree(e.path) === 0).map((e) => ({ path: e.path, name: e.name, category: flat(e.category)[0] || NO_CATEGORY }));
  const busiest = list.map((e) => ({ path: e.path, name: e.name, category: flat(e.category)[0] || NO_CATEGORY, ties: degree(e.path), out: out.get(e.path).size, in: inn.get(e.path).size }))
    .filter((x) => x.ties > 0).sort((a, b) => b.ties - a.ties || byName(a, b)).slice(0, SHOW_BUSIEST);
  const byCat = tally(cats).map((c) => ({ key: c.key, total: c.count, done: catDone.get(c.key) || 0, pct: pct(catDone.get(c.key) || 0, c.count) }));
  years.sort((a, b) => a.ordinal - b.ordinal || byName(a.entry, b.entry));
  const first = years[0]?.entry, last = years.at(-1)?.entry;
  recent.sort((a, b) => b.time - a.time || byName(a, b));
  let danglingLinks = 0;
  for (const n of dangling.values()) danglingLinks += n;
  return {
    total: list.length,
    byType: tally(types),
    byCategory: tally(cats),
    words,
    ties: pairs.size,
    complete: { done, total: list.length, pct: pct(done, list.length), byCategory: byCat },
    unfinished: unfinished.sort(byName),
    gaps: {
      noSummary: noSummary.sort(byName),
      orphans: orphans.sort(byName),
      noCover: noCover.sort(byName),
      dangling: { links: danglingLinks, entries: dangling.size },
    },
    span: first ? { min: first.year, max: last.year, count: years.length, first, last } : null,
    recent: recent.slice(0, SHOW_RECENT).map((r) => ({ path: r.path, name: r.name, category: r.category, updated: r.updated })),
    busiest,
  };
}

// ---------- the view ----------

function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const relKeys = () => Array.from(new Set(Object.keys(azurRelations.helpers.KIND_MAP).concat(Object.keys(CFG.relations || {}))));
  const homes = () => (plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [])
    .filter(Boolean).map((p) => String(p).split("\\").join("/").replace(/\/+$/, "") + "/");
  // the excluded folder a note lives in is its own world; "" is the main world
  const homeOf = (path) => (path ? homes().find((p) => String(path).startsWith(p)) || "" : "");
  const worldLabel = (path) => { const h = homeOf(path); return h ? h.replace(/\/$/, "").split("/").pop() : (CFG.worldName || "Main world"); };
  const fmt = (n) => Number(n).toLocaleString();
  const plural = (n, one, many) => fmt(n) + " " + (n === 1 ? one : many);

  async function collect(focusPath, stale) {
    const inScope = azurScope(plugin.settings, focusPath), rows = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = fmOf(f);
      if (azurIsEntryFm(fm) && azurFmVisible(fm) && azurEntryAsOf(fm, plugin.worldYear)) rows.push({ f, fm });
    }
    const entries = [];
    for (let i = 0; i < rows.length; i += 40) {
      const part = await Promise.all(rows.slice(i, i + 40).map(async ({ f, fm }) => {
        let text = "";
        try { text = await app.vault.cachedRead(f); } catch (e) { console.error("Lorebook World statistics: could not read " + f.path, e); }
        const cache = app.metadataCache.getFileCache(f);
        return { path: f.path, name: f.basename, type: String(fm.type || ""), category: flat(fm.category)[0] || "", fm, links: ((cache && cache.links) || []).map((l) => l.link), body: azurHideSecretsFor(stripFrontmatter(text), fm) };
      }));
      if (stale()) return null;
      entries.push(...part);
    }
    const known = new Set();
    const files = typeof app.vault.getFiles === "function" ? app.vault.getFiles() : app.vault.getMarkdownFiles();
    for (const f of files) {
      known.add(noExt(f.path).toLowerCase()); known.add(String(f.name || tail(f.path)).toLowerCase());
      if (f.basename) known.add(String(f.basename).toLowerCase());
    }
    const stats = computeWorldStats(entries, relKeys(), known);
    stats.finish = collectFinish(entries);
    return stats;
  }
  // How finished is it: the entries were already cut down to the ones this viewer may see; isVisible checks again.
  function collectFinish(entries) {
    const isVisible = (e) => azurFmVisible(e.fm) && azurPathVisible(e.path);
    const out = finish.buildFinish(entries, azurEntrySchema(plugin.settings), { relKeys: relKeys(), isVisible });
    const cover = new Map(entries.map((e) => [e.path, coverName(e.fm && e.fm.cover_image)]));
    for (const r of out.entries) r.cover = cover.get(r.path) || "";
    // a name that only a note leads to is "named but without a page": the note being hidden or not is the entry's
    // visibility above; a note that exists but is hidden still counts as a page, so its name is never listed
    out.wanted = finish.wantedNames(entries, (target, source) => app.metadataCache.getFirstLinkpathDest(target, source), azurWanted.helpers.wantedFromEntries, isVisible, SHOW_WANTED);
    return out;
  }

  class StatsView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      Object.assign(this, { focusPath: null, token: 0, closed: false, shown: false, tab: "counts", order: "missing", kind: "all", sel: "", last: null });
      this.renderSoon = makeDebounce(() => this.render(), 800);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "World statistics"; }
    getIcon() { return "bar-chart-3"; }
    async onOpen() {
      const root = this.contentEl;
      root.addClass("azur-wstats");
      const bar = root.createEl("header", { cls: "azur-wstats-toolbar azur-view-bar" });
      this.titleEl2 = bar.createEl("h2", { cls: "azur-wstats-title azur-view-title", text: "World statistics" });
      this.worldEl = bar.createDiv({ cls: "azur-wstats-world" });
      // two sections of one page: the counts, and how finished each entry is
      this.tabsEl = bar.createDiv({ cls: "azur-wstats-tabs", attr: { role: "group", "aria-label": "World statistics sections" } });
      this.tabButtons = [["counts", "Counts"], ["finish", "How finished is it"]].map(([id, text]) => {
        const b = this.tabsEl.createEl("button", { cls: "azur-wstats-btn azur-wstats-tab", text, attr: { type: "button", "data-tab": id } });
        b.addEventListener("click", () => { this.tab = id; this.syncTabs(); if (this.last) this.draw(this.last); });
        return b;
      });
      this.syncTabs();
      const btn = bar.createEl("button", { cls: "azur-wstats-btn", text: "Refresh" });
      btn.setAttribute("aria-label", "Count the world again");
      btn.addEventListener("click", () => { this.renderSoon.cancel(); this.render(); });
      this.bodyEl = root.createDiv({ cls: "azur-wstats-body" });
      azurFoldViewHeader(this, plugin, root, bar);
      this.follow();
      this.registerEvent(app.workspace.on("file-open", () => this.follow()));
      this.registerEvent(app.workspace.on("active-leaf-change", (leaf) => { if (leaf !== this.leaf) this.follow(); }));
      this.registerEvent(app.metadataCache.on("changed", (file) => { if (file && file.extension === "md") this.renderSoon(); }));
      this.registerEvent(app.metadataCache.on("deleted", () => this.renderSoon()));
      this.registerEvent(app.vault.on("rename", () => this.renderSoon()));
      this.render();
    }
    syncTabs() {
      for (const b of this.tabButtons || []) {
        const on = b.getAttribute("data-tab") === this.tab;
        b.setAttribute("aria-pressed", String(on));
        b.classList.toggle("is-on", on);
      }
    }
    async onClose() {
      this.closed = true;
      this.token++;
      this.renderSoon.cancel();
    }
    // The world is the one of the note that is open; with no note open yet, the main world.
    follow() {
      try {
        const mv = app.workspace.getActiveViewOfType(obsidian.MarkdownView), f = mv && mv.file;
        if (!f || f.path === this.focusPath) return;
        const before = homeOf(this.focusPath);
        this.focusPath = f.path;
        if (this.shown && homeOf(f.path) !== before) this.renderSoon();
      } catch (e) { console.error("Lorebook World statistics: follow failed", e); }
    }
    openEntry(path, ev) {
      const f = app.vault.getAbstractFileByPath(path), lf = app.workspace.getLeaf(ev ? obsidian.Keymap.isModEvent(ev) : false);
      if (!(f instanceof obsidian.TFile)) return;
      (lf === this.leaf ? app.workspace.getLeaf("tab") : lf).openFile(f).catch((e) => console.error("Lorebook World statistics: open failed", e));
    }
    onLorebookYearChange() { this.render(); }
    async render() {
      const my = ++this.token;
      try {
        if (!this.bodyEl) return;
        if (!this.shown) { this.bodyEl.empty(); this.bodyEl.createDiv({ cls: "azur-wstats-note", text: "Counting the world…" }); }
        const stats = await collect(this.focusPath, () => this.closed || my !== this.token);
        if (!stats || this.closed || my !== this.token) return;
        this.shown = true;
        this.worldEl.setText(worldLabel(this.focusPath));
        this.last = stats;
        const top = this.bodyEl.scrollTop;
        this.draw(stats);
        this.bodyEl.scrollTop = top;
      } catch (e) {
        console.error("Lorebook World statistics: render failed", e);
        if (!this.closed && this.bodyEl && my === this.token) { this.bodyEl.empty(); this.bodyEl.createDiv({ cls: "azur-wstats-note", text: "The statistics could not be counted. See the developer console." }); }
      }
    }
    draw(s) {
      const body = this.bodyEl;
      body.empty();
      if (!s.total) {
        body.createDiv({ cls: "azur-wstats-note", text: "This world has no entries yet. Create one with New entry in the Lorebook menu." });
        return;
      }
      if (this.tab === "finish") { this.drawFinish(s.finish); return; }
      const cards = body.createDiv({ cls: "azur-wstats-cards" });
      const card = (title, wide) => {
        const c = cards.createDiv({ cls: "azur-wstats-card" + (wide ? " is-wide" : "") });
        c.createDiv({ cls: "azur-wstats-card-title", text: title });
        return c;
      };
      const sub = (parent, text) => parent.createDiv({ cls: "azur-wstats-sub", text });
      const bars = (parent, rows, max, label) => {
        const box = parent.createDiv({ cls: "azur-wstats-bars" });
        for (const r of rows) {
          const row = box.createDiv({ cls: "azur-wstats-bar" });
          row.createSpan({ cls: "azur-wstats-bar-label", text: r.key });
          const track = row.createDiv({ cls: "azur-wstats-track" });
          track.createDiv({ cls: "azur-wstats-fill" }).style.width = (max ? Math.max(2, Math.round((100 * r.value) / max)) : 0) + "%";
          row.createSpan({ cls: "azur-wstats-bar-val", text: label(r) });
        }
      };
      const links = (parent, items, limit, note) => {
        if (!items.length) { parent.createDiv({ cls: "azur-wstats-ok", text: "None. Nothing to fix here." }); return; }
        const ul = parent.createEl("ul", { cls: "azur-wstats-list" });
        for (const it of items.slice(0, limit)) {
          const a = ul.createEl("li").createEl("a", { cls: "azur-wstats-link", text: it.name, href: "#" });
          const more = note && note(it);
          if (more) a.parentElement.createSpan({ cls: "azur-wstats-aside", text: more });
          a.addEventListener("click", (ev) => { ev.preventDefault(); this.openEntry(it.path, ev); });
        }
        if (items.length > limit) ul.createEl("li", { cls: "azur-wstats-more", text: "and " + fmt(items.length - limit) + " more" });
      };

      const t = card("Totals", true);
      const nums = t.createDiv({ cls: "azur-wstats-nums" });
      [[s.total, "entries"], [s.words, "words"], [s.ties, "ties"]].forEach(([n, l]) => {
        const d = nums.createDiv({ cls: "azur-wstats-num" });
        d.createDiv({ cls: "azur-wstats-big", text: fmt(n) });
        d.createDiv({ cls: "azur-wstats-numlabel", text: l });
      });
      const two = t.createDiv({ cls: "azur-wstats-two" });
      const left = two.createDiv(), right = two.createDiv();
      sub(left, "By type");
      bars(left, s.byType.map((r) => ({ key: r.key, value: r.count })), s.byType[0].count, (r) => fmt(r.value));
      sub(right, "By category");
      bars(right, s.byCategory.map((r) => ({ key: r.key, value: r.count })), s.byCategory[0].count, (r) => fmt(r.value));

      const c = card("Completion");
      const big = c.createDiv({ cls: "azur-wstats-nums" }).createDiv({ cls: "azur-wstats-num" });
      big.createDiv({ cls: "azur-wstats-big", text: s.complete.pct + "%" });
      big.createDiv({ cls: "azur-wstats-numlabel", text: fmt(s.complete.done) + " of " + plural(s.complete.total, "entry", "entries") + " finished" });
      bars(c, [{ key: "All entries", value: s.complete.pct, raw: s.complete }].concat(s.complete.byCategory.map((r) => ({ key: r.key, value: r.pct, raw: r }))), 100, (r) => r.raw.pct + "%  (" + r.raw.done + "/" + r.raw.total + ")");
      sub(c, s.unfinished.length ? "Unfinished" : "Every entry is finished");
      if (s.unfinished.length) links(c, s.unfinished, SHOW_UNFINISHED, (it) => it.category);

      const g = card("Gaps worth fixing");
      sub(g, "No summary (" + fmt(s.gaps.noSummary.length) + ")");
      links(g, s.gaps.noSummary, SHOW_GAP);
      sub(g, "No ties at all (" + fmt(s.gaps.orphans.length) + ")");
      links(g, s.gaps.orphans, SHOW_GAP);
      sub(g, "No cover picture (" + fmt(s.gaps.noCover.length) + ")");
      links(g, s.gaps.noCover, SHOW_GAP);
      sub(g, "Links to notes that do not exist");
      const d = s.gaps.dangling;
      g.createDiv({ cls: d.links ? "azur-wstats-warn" : "azur-wstats-ok", text: d.links ? plural(d.links, "link", "links") + " in " + plural(d.entries, "entry", "entries") + ". The Missing names list shows them." : "None. Every link leads somewhere." });

      const tm = card("Time");
      sub(tm, "In-world years");
      if (s.span) {
        tm.createDiv({ cls: "azur-wstats-span", text: yearText(s.span.min) + (s.span.max !== s.span.min ? " to " + yearText(s.span.max) : "") });
        tm.createDiv({ cls: "azur-wstats-aside", text: plural(s.span.count, "entry has", "entries have") + " a start date" + (s.span.max !== s.span.min ? ", from " + s.span.first.name + " to " + s.span.last.name : "") });
      } else tm.createDiv({ cls: "azur-wstats-note", text: "No entry has a start date yet." });
      sub(tm, "Touched last");
      if (s.recent.length) links(tm, s.recent, SHOW_RECENT, (it) => it.updated);
      else tm.createDiv({ cls: "azur-wstats-note", text: "No entry has an updated date." });

      const b = card("Busiest entries");
      if (s.busiest.length) {
        const rows = s.busiest.map((r) => ({ key: r.name, value: r.ties, raw: r }));
        const box = b.createDiv({ cls: "azur-wstats-bars" });
        for (const r of rows) {
          const row = box.createDiv({ cls: "azur-wstats-bar" });
          const a = row.createEl("a", { cls: "azur-wstats-link azur-wstats-bar-label", text: r.key, href: "#" });
          a.addEventListener("click", (ev) => { ev.preventDefault(); this.openEntry(r.raw.path, ev); });
          row.createDiv({ cls: "azur-wstats-track" }).createDiv({ cls: "azur-wstats-fill" }).style.width = Math.max(2, Math.round((100 * r.value) / rows[0].value)) + "%";
          const val = row.createSpan({ cls: "azur-wstats-bar-val", text: fmt(r.value) });
          val.setAttribute("title", r.raw.out + " outgoing, " + r.raw.in + " incoming");
        }
      } else b.createDiv({ cls: "azur-wstats-note", text: "No entry is tied to another yet." });
    }

    // ---------- How finished is it ----------
    // Tiles of completeness (the world, then each kind), a tile per entry, and a panel for the selected entry with
    // what it lacks. Flex only, no grid. Nothing here writes: Fill in opens the entry editor on the missing field.
    drawFinish(f) {
      const body = this.bodyEl, root = body.createDiv({ cls: "azur-wfin" });
      if (!f.entries.length) {
        root.createDiv({ cls: "azur-wstats-note", text: "No character, place, faction or item to check yet. Create one with New entry in the Lorebook menu." });
        return;
      }
      const redraw = () => { body.empty(); this.drawFinish(f); };
      const bar = (parent, pct, kind) => {
        const track = parent.createDiv({ cls: "azur-wstats-track azur-wfin-track" });
        const fill = track.createDiv({ cls: "azur-wstats-fill azur-wfin-fill" + (pct === 100 ? " is-full" : "") });
        fill.style.width = pct + "%";
        if (kind) track.setAttribute("data-kind", kind);
        return track;
      };
      const pictures = new Map();
      const pictureOf = (r) => {
        if (!r.cover) return "";
        if (pictures.has(r.path)) return pictures.get(r.path);
        let src = "";
        try {
          const dest = app.metadataCache.getFirstLinkpathDest(r.cover, r.path);
          if (dest && azurPathVisible(dest.path)) src = app.vault.getResourcePath(dest);
        } catch (e) { console.error("Lorebook World statistics: could not find the picture of " + r.path, e); }
        pictures.set(r.path, src);
        return src;
      };
      const face = (parent, r, size) => {
        const src = pictureOf(r);
        if (src) { const img = parent.createEl("img", { cls: "azur-wfin-pic is-" + size, attr: { src, alt: "", loading: "lazy" } }); img.setAttribute("data-kind", r.kind); return img; }
        const glyph = parent.createSpan({ cls: "azur-wfin-glyph is-" + size, text: (String(r.name).trim()[0] || "?").toUpperCase(), attr: { "aria-hidden": "true" } });
        glyph.setAttribute("data-kind", r.kind);
        return glyph;
      };

      const head = root.createDiv({ cls: "azur-wfin-head" });
      head.createEl("h3", { cls: "azur-wfin-title", text: "How finished is the world" });
      head.createSpan({ cls: "azur-wfin-sub", text: "What each entry still lacks" });
      const order = head.createDiv({ cls: "azur-wfin-order", attr: { role: "group", "aria-label": "Order the entries" } });
      order.createSpan({ cls: "azur-wfin-sub", text: "Order by" });
      for (const [id, text] of [["missing", "Most missing"], ["az", "A to Z"], ["written", "As written"]]) {
        const b = order.createEl("button", { cls: "azur-wstats-btn azur-wfin-sort" + (this.order === id ? " is-on" : ""), text, attr: { type: "button", "aria-pressed": String(this.order === id) } });
        b.addEventListener("click", () => { this.order = id; redraw(); });
      }

      const kinds = [{ id: "all", label: "Whole world", entries: f.world.entries, complete: f.world.complete, pct: f.world.pct }].concat(f.kinds);
      if (!kinds.some((k) => k.id === this.kind)) this.kind = "all";
      const row = root.createDiv({ cls: "azur-wfin-kinds" });
      for (const k of kinds) {
        const on = this.kind === k.id;
        const t = row.createEl("button", { cls: "azur-wfin-kind" + (on ? " is-on" : ""), attr: { type: "button", "aria-pressed": String(on), "data-kind": k.id } });
        t.createSpan({ cls: "azur-wfin-kind-name", text: k.label });
        t.createSpan({ cls: "azur-wfin-kind-pct", text: k.pct + "%" });
        bar(t, k.pct, k.id);
        t.createSpan({ cls: "azur-wfin-kind-count", text: plural(k.entries, "entry", "entries") + ", " + fmt(k.complete) + " complete" });
        t.addEventListener("click", () => { this.kind = k.id; redraw(); });
      }

      const list = finish.orderEntries(f.entries.slice(), this.order, this.kind);
      const main = root.createDiv({ cls: "azur-wfin-main" });
      const mosaic = main.createEl("section", { cls: "azur-wfin-mosaic", attr: { "aria-label": "Entries" } });
      mosaic.createDiv({ cls: "azur-wfin-sub", text: plural(list.length, "entry", "entries") + " · " + plural(list.reduce((n, r) => n + r.missing.length, 0), "thing", "things") + " still to write" });
      const side = main.createEl("aside", { cls: "azur-wfin-side", attr: { "aria-label": "The selected entry" } });
      if (!list.some((r) => r.path === this.sel)) this.sel = list[0] ? list[0].path : "";
      const tiles = mosaic.createDiv({ cls: "azur-wfin-tiles" }), buttons = new Map();
      for (const r of list) {
        const m = r.missing.length, on = r.path === this.sel;
        const t = tiles.createEl("button", { cls: "azur-wfin-tile" + (on ? " is-on" : "") + (m ? "" : " is-done"), attr: { type: "button", "aria-pressed": String(on), "aria-label": r.name + ", " + r.pct + " percent written", "data-kind": r.kind } });
        face(t, r, "small");
        const text = t.createDiv({ cls: "azur-wfin-tile-text" });
        text.createSpan({ cls: "azur-wfin-tile-name", text: r.name });
        bar(text, r.pct, r.kind);
        text.createSpan({ cls: "azur-wfin-tile-left", text: m ? m + " missing" : "Complete" });
        buttons.set(r.path, t);
        t.addEventListener("click", () => {
          this.sel = r.path;
          for (const [p, b] of buttons) { b.classList.toggle("is-on", p === r.path); b.setAttribute("aria-pressed", String(p === r.path)); }
          panel(r);
        });
      }
      if (!list.length) mosaic.createDiv({ cls: "azur-wstats-note", text: "No entry of this kind." });

      const fill = (r, item) => {
        const file = app.vault.getAbstractFileByPath(r.path), form = plugin.azurEntryForm;
        if (!(file instanceof obsidian.TFile)) return;
        if (item.derived || !form || typeof form.edit !== "function") { this.openEntry(r.path, null); return; }
        Promise.resolve(form.edit(file, { focusField: item.focus })).catch((e) => console.error("Lorebook World statistics: could not open the editor", e));
      };
      const panel = (r) => {
        side.empty();
        if (!r) return;
        side.setAttribute("data-kind", r.kind);
        side.createDiv({ cls: "azur-wfin-side-kind", text: r.kind === "other" && r.category ? r.category : (f.kinds.find((k) => k.id === r.kind) || {}).one || "Entry" });
        const top = side.createDiv({ cls: "azur-wfin-side-head" });
        face(top, r, "large");
        const who = top.createDiv({ cls: "azur-wfin-side-who" });
        const a = who.createEl("a", { cls: "azur-wstats-link azur-wfin-side-name", text: r.name, href: "#" });
        a.addEventListener("click", (ev) => { ev.preventDefault(); this.openEntry(r.path, ev); });
        who.createSpan({ cls: "azur-wfin-side-pct", text: r.pct + "% written" });
        side.createEl("h4", { cls: "azur-wfin-h", text: "Checklist" });
        const ul = side.createEl("ul", { cls: "azur-wfin-check" });
        for (const item of r.items) {
          const li = ul.createEl("li", { cls: "azur-wfin-item" + (item.present ? " is-present" : " is-missing") });
          li.createSpan({ cls: "azur-wfin-box", attr: { "aria-hidden": "true" } });
          const label = li.createSpan({ cls: "azur-wfin-item-label" });
          label.createSpan({ text: item.label });
          label.createSpan({ cls: "azur-wfin-visually", text: item.present ? ", done" : ", missing" });
          if (!item.present && item.hint) li.setAttribute("title", item.hint);
          if (item.present) continue;
          const b = li.createEl("button", { cls: "azur-wfin-fill-in", text: item.derived ? "Open" : "Fill in", attr: { type: "button", "aria-label": (item.derived ? "Open " : "Fill in ") + item.label + " for " + r.name } });
          b.addEventListener("click", () => fill(r, item));
        }
        if (!r.missing.length) side.createDiv({ cls: "azur-wstats-ok", text: "Nothing missing. Every item on the checklist is there." });
        side.createEl("h4", { cls: "azur-wfin-h is-spaced", text: "Named, but no page yet" });
        if (!f.wanted.length) { side.createDiv({ cls: "azur-wstats-ok", text: "Every name that the notes link has a page." }); return; }
        const gl = side.createEl("ul", { cls: "azur-wfin-ghosts" });
        for (const w of f.wanted) {
          const li = gl.createEl("li", { cls: "azur-wfin-ghost" });
          const open = li.createEl("button", { cls: "azur-wfin-ghost-name", text: w.name, attr: { type: "button", title: "Open the entry form with this name" } });
          li.createSpan({ cls: "azur-wfin-sub", text: "named in " + plural(w.count, "note", "notes") });
          open.addEventListener("click", () => { if (plugin.azurEntryForm) plugin.azurEntryForm.open({ name: w.name, type: w.guess.type, category: w.guess.category }); });
        }
      };
      panel(list.find((r) => r.path === this.sel));
    }
  }
  return { StatsView };
}

// ---------- plugin hook ----------

function azurWorldStats(plugin) {
  try {
    if (plugin.settings && plugin.settings.worldStats === false) return;
    const { StatsView } = defineView(plugin);
    plugin.registerView(VIEW_TYPE, (leaf) => new StatsView(leaf));
    const open = async () => {
      try {
        const ws = plugin.app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        if (!leaf) await (leaf = ws.getLeaf("tab")).setViewState({ type: VIEW_TYPE, active: true });
        ws.revealLeaf(leaf);
      } catch (e) { console.error("Lorebook World statistics: open failed", e); }
    };
    plugin.addCommand({ id: "open-world-stats", name: "Open world statistics", callback: () => open() });
  } catch (e) { console.error("Lorebook World statistics: init failed", e); }
}
azurWorldStats.helpers = { computeWorldStats, countWords, stripFrontmatter, stripRecord, linkKeys, startYear, completeness: finish.completeness, buildFinish: finish.buildFinish, orderEntries: finish.orderEntries, wantedNames: finish.wantedNames, finishKinds: finish.KINDS };
return azurWorldStats;
})();

module.exports = {
  azurWorldStats,
};
